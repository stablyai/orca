# Pass rule for the Mac Bun server

**Changed once, before any Mac measurement with this harness, prompted by the arm64 Linux outcome.** That study ended "not proven" because one of its eight control rows missed zero by 0.07 ms (interval +0.07 to +0.41 ms on a 10 ms margin). The old control asked every interval to include zero, which two identical servers fail by luck about one time in three. The first version of this rule had copied it. Mac numbers known when this was written: only the first look, with another harness, at start-up time and memory. None exist for any control row.

Synthetic data only. arm64 (macOS 15) and Intel (macOS 15) are judged apart; one may pass without the other.

## What is measured

The programs are built from the exact commit intended to merge, rebased on a main that has the change to the terminal output path (#85346), with nothing added. Both servers carry no test code. Every job checks the commit and the checksum of the Bun package before it starts. The functional checks run on the same source, built apart with a switch to make a server hang.

If main changes the measured paths afterwards, the change is listed in the report. The measurement is not repeated for it.

Approved as commit 6186233e2bc. Since then only this section was added and the running time below was filled in; no margin, row, count or statistic changed.

## Arms

`nodeA` and `nodeB` (the same Node server) and `bun`. The terminal daemon runs on the same Node in every arm, and the harness refuses to measure if it does not. All servers are up together and one is active at a time. Every round starts every server afresh, so a round is one independent sample. Each round first gives every server the same unmeasured warm-up output.

**Order.** For the starts, the memory readings and each operation, the six possible orders of the three servers are each used once per six rounds, in random sequence. So each Node server goes before the other equally often. The order is stored with every result, and the control is also shown split by which Node server went first, for information.

## Harness faults fixed first

- **Prompt detection** sends the wait, gives it 500 ms to register, and only then types. The dialog's words come from a file, so the echo of the typed command never holds them.
- **Test text** is cut at line ends with the colours reset, never inside an escape sequence.
- **Start-up** in the first look always had an empty compile cache for Node. Now it is filled by two starts before round 1, as on a host that has run this version before, and the run stops if it is missing. Both the first start on a new profile and the start after it are measured this way.
- **Memory** in the first look gave Bun its own daemon. Here the daemon is Node's in every arm.
- **Noisy rows** get more repeats in each round: 18 Ctrl+C presses (was 6), and 9 runs each of the colour and agent-shaped output (was 1). Colour output comes from a file instead of being generated while it is timed.

## Statistic

p50 rows and output times: median over rounds of the paired difference. p95 rows: difference of the p95 of all pooled samples. 95% interval: bootstrap over whole rounds within each job. `bun` is compared with the mean of `nodeA` and `nodeB`.

## Control rows

| Row                                | Margin                  | Control: whole interval inside | Bun: upper end at most |
| ---------------------------------- | ----------------------- | ------------------------------ | ---------------------- |
| Typing in a flood, p50             | 5 ms                    | ±1.25 ms                       | 3.75 ms                |
| Typing in a flood, p95             | 10 ms, or 10% if larger | ±25% of the margin             | 75% of the margin      |
| Ctrl+C in a flood, p50             | 5 ms                    | ±1.25 ms                       | 3.75 ms                |
| Ctrl+C in a flood, p95             | 10 ms, or 10% if larger | ±25% of the margin             | 75% of the margin      |
| 50 MB, colour, agent-shaped output | 5%                      | ±1.25%                         | 3.75%                  |
| Prompt detection, p50              | 25 ms                   | ±6.25 ms                       | 18.75 ms               |

1. **The control passes** if on every control row the whole `nodeB - nodeA` interval lies within a quarter of the margin, both ways. It need not include zero. If any row fails, that chip is not proven.
2. **Bun passes** if on every control row
   - the upper end of its interval is at most three quarters of the margin. The quarter the instrument may be wrong by is taken off, so a pass still means the slowdown is within the full margin. This is stricter than before.
   - the lower end is at most 1 ms (1% for output, 5 ms for detection), as before, so a real slowdown inside the margin fails too.
3. **Also required, as before:**
   - server CPU for the 50 MB and agent-shaped output: upper end within 5%, lower end at most 1%
   - start-up on a new profile and again: upper end within 10%
   - upper end at or below Node, idle and after the work, for each of: the server's footprint, its resident size, and the footprint and resident size of the server with its daemon and children; and for the server's peak footprint
   - every dialog recognised, with the same reasons as Node
   - no failed operation that Node does not also have

Resident size counts program-file pages that macOS can drop, and counts pages shared by several processes once for each. It is judged all the same.

Quiet typing is reported without a gate. Everything where Bun is slower or larger than Node is listed, passed or not.

## Size: fixed, no extension

504 rounds for each chip: 12 jobs of 42. No rounds are added afterwards, whatever the result.

- If fewer than 454 rounds (90%) are complete in every row, the chip is not proven.
- A job is run again only if its machine died and left no result file, so nobody can have seen its numbers. Such jobs are named in the report.
- Failed rounds are listed and count against no arm unless one server caused them.
- One shakedown job of 6 rounds for each chip comes first. Only its round time, failed operations and stored orders are read, not its timings or memory, and its rounds are never counted. If 42 rounds don't fit in one job, the 504 are split over more jobs. A harness fault found later throws away the whole run, whatever its numbers say.
- The trial took 215 to 229 s a round on arm64 and 282 to 354 s on Intel, so 42 rounds fit in one job. At most 5 jobs run at once.
- Jobs do not print results; they are read once, when all are in.

## Chance of failing the control by luck

For two identical servers, over all eight rows together, from the noise in the arm64 study's 1,326 rounds, scaled to 504 rounds:

| Noise on the Mac compared with that study | This rule  |
| ----------------------------------------- | ---------- |
| Same                                      | under 0.1% |
| 1.5 times                                 | about 0.1% |
| 2 times                                   | about 8%   |
| 2.5 times                                 | about 44%  |

The old "includes zero" rule: about 30 to 40% in a simulation with the same data, at any noise level.

This assumes the extra repeats are independent of each other. In the arm64 data they look so: the first and last three Ctrl+C presses of a round are uncorrelated (0.03), and so are the differences between colour, agent-shaped and 50 MB output (-0.12 to -0.08). Without the extra repeats the colour row alone would fail about half the time. Mac noise on these rows is not known. If it is much higher the control fails, which reads "not proven" and never as a pass.

If one identical server really were off by a quarter of a margin or more, a row would still pass at most about 2.5% of the time.
