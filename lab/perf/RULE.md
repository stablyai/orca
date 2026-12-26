# Pass rule for the Mac Bun server

Written and committed before any measurement with this harness. Synthetic data only. arm64 (macOS 15) and Intel (macOS 15) are judged apart; one may pass without the other.

It is the arm64 Linux rule with the changes below. A shakedown run that finds a harness fault is thrown away whole, whatever its numbers say, and is named in the report.

## Arms

`nodeA` and `nodeB` (the same Node server) and `bun`. The terminal daemon runs on the same Node in every arm, and the harness refuses to measure if it does not. All servers are up together, one is active at a time, and the order is random for each operation. Every round starts every server afresh, so a round is one independent sample. Each round first gives every server the same unmeasured warm-up output.

## Harness faults fixed first

- **Prompt detection** sends the wait, gives it 500 ms to register, and only then types. The dialog's words come from a file, so the echo of the typed command never holds them.
- **Test text** is cut at line ends with the colours reset, never inside an escape sequence.
- **Start-up** in the first look on a Mac always had an empty compile cache for Node. Now the cache is filled by two starts before round 1, as on a host that has run this version before, and the run stops if the cache is missing. Both the first start on a new profile and the start after it are measured this way.
- Memory in the first look gave Bun its own daemon. Here the daemon is Node's in every arm.

## Statistic

p50 rows and output times: median over rounds of the paired difference. p95 rows: difference of the p95 of all pooled samples. 95% interval: bootstrap over whole rounds within each job. `bun` is compared with the mean of `nodeA` and `nodeB`.

## Control rows

| Row                                      | Margin                        |
| ---------------------------------------- | ----------------------------- |
| Typing in a flood, p50 / p95             | 5 ms / 10 ms or 10% if larger |
| Ctrl+C in a flood, p50 / p95             | 5 ms / 10 ms or 10% if larger |
| 50 MB plain, colour, agent-shaped output | 5%                            |
| Prompt detection, p50                    | 25 ms                         |

1. **The control must pass.** On every control row the `nodeB - nodeA` interval includes 0 and stays inside the margin both ways. If not, the same number of jobs is added once, with the same programs, and all rounds are pooled. Still not: that chip is not proven.
2. **Bun passes** if on every control row the upper end of its interval is within the margin and the lower end is at most 1 ms (1% for output, 5 ms for detection), so a real slowdown inside the margin fails too.
3. **Also required:**
   - server CPU for the 50 MB and agent-shaped output: upper end within 5%, lower end at most 1%
   - start-up on a new profile and again: upper end within 10%
   - upper end at or below Node, idle and after the work, for each of: the server's footprint, its resident size, and the footprint and resident size of the server with its daemon and children; and for the server's peak footprint
   - every dialog recognised, with the same reasons as Node
   - no failed operation that Node does not also have

Resident size counts program-file pages that macOS can drop, and counts pages shared by several processes once for each. It is judged all the same.

Quiet typing is reported without a gate. Everything where Bun is slower or larger than Node is listed, passed or not.

## Size

3 runners for each chip, 120 minutes each. Failed rounds are listed and count against no arm unless one server caused them. The programs are the ones from the functional checks. They carry one extra signal handler, on Bun only, that is never used here.
