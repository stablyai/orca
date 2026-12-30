# Which part of #89382 makes `snapshot linkrow` slower on Node, and is a smaller PR better?

Written before the run. Main plus one part each, a second copy of main (`same`), and `small` = parser + options. `options` includes the fix for `_core` as an option name.

- Node without collections in the rows (elapsed time on macOS and Windows, processor time on Linux), Bun processor time; 16 or 18 passes per start, the first 8 dropped, median per start, difference of logarithms per start, 95% t interval.
- A part is the cause of a loss only if its interval is above 0 after correcting for the 21 rows and `same` isn't. Otherwise: not shown.
- Expected from earlier runs: `lines` is the cause, `small` keeps the speed gains and gives up its memory gain on long history.
- This run chooses what to propose. It decides nothing about merging.
