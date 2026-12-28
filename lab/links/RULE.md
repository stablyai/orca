# Did output with links get slower?

Written before the first run. Linux x64, 2 jobs, Node 24.22.3, processor time per 6,000 lines of the headless terminal. One process per variant and round, in rotated order, 20 rounds. Memory once per variant, only reported.

Variants: `old` = v1.4.324, `b51`/`a51` = just before/after #86051, `main`, `same` = main again (control), `fix` = main with the two lines of #87558, `noL` = `fix` with the old link service, `noB` = main with the old line storage.

Output: `each` one link per line, `tenth` one line in ten, `id` links with an id. All with the fast path off, as Node runs today; `each` also with it on.

Figure per pair: median of the per-round ratios, with a 95% bootstrap interval per job.

- **Control:** `same` against `main` must stay within 2% in both jobs, or that row is undecided.
- **Slower:** the lower bound is above +2% in both jobs. **Not slower:** the upper bound is below +2% in both. Anything else is undecided.
- **Question 1:** `main` against `old`. **Question 2:** `fix` against `old`: is it gone with #87558?
- **Cause:** `a51` against `b51`; `noL` and `noB` against `fix` and `main`. A part is the cause if taking it out wins back at least half of the slowdown and its interval stays below 0 in both jobs.

No second try and no added jobs for the same question.
