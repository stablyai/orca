# Time the trimming check takes in the terminal service (PR 95083)

Written and pushed before any CI value exists. Values from a busy shared computer led to the time budget; they are no verdict.

What runs: the service's own code (the buffer's take, the live screen, the encoded reply), bundled from the exact commits in trim.json, in a fresh process each time, so nothing is
warmed up. Each process holds 20 terminals with the same recorded output and takes them one after another. It is not the packaged service itself.

- `main`: main's code.
- `pr`: the PR's code, with the check timed from outside.
- `pause`: the PR's code with the check replaced by a loop that only waits 4 ms, the check's budget. What it takes longer than that is the machine's doing.
- `free`: the PR's code without a budget. Never judged; it shows how long the check needs, and so what another budget would give.

Engines: Electron's Node and Bun, both in the versions of the PR. Systems: Linux and Windows, three machines each, all variants on each machine, their order rotating.
Output: the ConPTY recordings of run 52698087204 that had overflowed (commands and agents), six commands recorded on a CI Linux machine, and three made to be the worst:
`late` (plain, with one unknown sequence in the part that is looked at last), `styles` (more styles than are carried, known only at the end) and `quiet` (plain, for comparison).
Each runs four times on the idle machine ("calm") and once with two busy processes per core ("loaded").

Judged for each system and engine; every one must pass:

1. The check blocks no terminal longer than 16.7 ms: the highest value counts, trimmed or not. A value above it is excused only when `pause` shows the machine does the same.
   Calm: `pause` has at least as many values above the limit and a highest one at least as high. Loaded, where the machine interrupts everything at random: the check isn't above the
   limit more often than `pause` by more than chance (one-sided exact test, 5%), and its highest value is at most 1.5 times that of `pause`. Otherwise it counts, garbage collection
   included.
2. 20 terminals whose output isn't trimmed: their checks take at most 100 ms together. The highest calm process counts, `late` and `styles` included, with the calm excuse of 1 applied to
   the sums of 20 waits. Loaded sums are reported.
3. The whole take is not made slower: its median and 95th percentile over all calm takes are at most 5 ms above main's.

Reported, not judged: median, 95th and 100th percentile of the check and of the whole take beside main's, and how often each recording that can be trimmed was trimmed or ran out of time.
If in one engine on one system most takes of trimmable recordings run out of time, trimming doesn't pay off there, and the lead decides.

No process is left out for being slow. A process that ends without a result makes the run incomplete, which isn't a pass.

A dry run on the shared computer (not CI, not judged) tested the script. There the 4 ms often ran out in a fresh process, even for plain output. The budget stays at 4 ms for this run: 20 checks
that lead nowhere may take 100 ms together, so 5 each, less what the last step before a look at the clock takes. If the run shows that too few terminals are trimmed, that is the result.

Run 52704967773: the build failed before anything was measured (a package was not built). Only the install step changed.
Run 52706046972: every timing job failed before the first measurement (the path of Electron was read wrongly). Only that line changed.

Run 52710172677 (PR 788c251f6ec, main 24766cdf74b): complete, 4,800 processes, no fault. Not passed.
Rule 1: calm passed on Linux in both engines and on Windows in Bun; on Windows in Node one check of 4,800 took 44.1 ms, with nothing like it in `pause`, so it counts. Loaded passed only on
Windows in Node. Rule 2 passed only on Linux in Bun; the highest sums elsewhere were 110.2 to 126.8 ms. Rule 3 passed everywhere.
