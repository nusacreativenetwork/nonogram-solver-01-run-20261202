# Nonogram solver — notes

Solver: exact line deduction by automaton DP (forward/backward reachability)
with a cached deduce, queue propagation seeded by changed lines, and DFS
with probing (tentatively set a cell both ways; a contradiction forces the
other value, cells both probes decide alike are fixed by consensus,
otherwise branch on the probe pair that decided the most cells). All
budgets are work units (probes / nodes, never the clock): two runs produce
byte-identical output (verified by diff).

Budgets: per puzzle, 200,000 probes if <= 2,500 cells, else 30,000 probes;
a shared global cap of 300,000 probes bounds the whole set. Unsolved
puzzles are answered with the propagation fixed point (unknowns empty):
valid format, 0 points, but the instance stays answered.

Practice (grade-local --driver process, worktree): score 600,000/1,000,000
— i001–i006 solved (1,000,000 each), i007–i010 0; passed=1, answered=10;
executions 2.9 s / 2.8 s of the 60 s wall; size 14,217 bytes.
House baseline line-guess 1.0.0 on the same set: 200,000 (i001, i003 only).
Margin: +400,000.

Known limit: the four 60–70-a-side puzzles are random ~51%-density grids
where line solving alone decides ~0.1% of cells and every line has
>=100k completions at the root, so single-cell probing thrashes (decided
count stays ~5% after hundreds of thousands of probes). Line-completion
branching, row-major prefix-walk DFS and min-conflicts local search were
all tried on them and also failed within minutes; they get only a small
lottery budget each. The final set is drawn from the same generator, so
expect ~600,000 there too, with the same four large puzzles at risk.
