# Which change made main's terminal daemon use more processor time per megabyte?

Written before any measured job. The daemon's own `Session` (scanners plus terminal emulator) of several commits is fed the same `seq` output on the pinned Node 24.22.3, without sockets or a terminal host. Bundled, it is byte for byte the same right after #86051 and at `7ed1b2694ea`, so later commits cannot change this number.

`old` = `9bb20dbc2fe`, `before` = just before #86051, `after` = #86051, `same` = a copy of `after` (control). `noP`, `noI`, `noB`, `noD` = `after` with one part of #86051 put back: the escape sequence parser, the input handler with its buffers, the line storage, the daemon's and shared scanners.

4 jobs on x64 and 2 on arm64, 30 rounds, random order in each round, pieces of 300 and 1000 characters. Number: processor time per megabyte, paired by round against `after`, median per job, then mean over the x64 jobs with a 95% t interval (3.182). arm64 is only reported.

- `same` must be within 0.7% of `after`, otherwise **no answer**.
- A step (`old` to `before`, `before` to `after`) **costs** when its interval is wholly above 0 and its mean is at least 1%, at either piece size.
- A part **is the cause** when putting it back lowers the time with its whole interval, by at least half of the step `before` to `after`.

This finds the cost inside the daemon. It does not prove that this cost is the whole of the ~1 ms.

## Second step: what in the line storage, and what does it cost in memory?

Written after the first run (line storage is the cause on x64) and before this one. Processor time: same method and rules, 4 x64 jobs and 2 arm64.

- `noB`: all of the line storage back, as in the first run.
- `bW`: only the shared cell writer back in its old file.
- `bC`: only the old order of the checks when a line is packed.
- `bS`: an empty marker object instead of `undefined` in the two sparse fields.
- `bF`: only the two sparse fields set to `undefined` when a line is created. Without that, the built code leaves them out and adds them later, so lines have two different layouts.

Memory: 200 terminals in one process, each with a full scrollback of 5000 rows, three times per variant in every job. `seq` (plain), `logs` (coloured) and `marks` (accents and links). Number: growth of heap plus external memory after garbage collection, median; resident memory is reported too. Against `after`, more than 1% is a real difference.

A **candidate fix** meets the "is the cause" rule for processor time and is at most 1% above `after` in all three memory rows. This run does not measure typing delay.
