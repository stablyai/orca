# Which change made main's terminal daemon use more processor time per megabyte?

Written before any measured job. The daemon's own `Session` (scanners plus terminal emulator) of several commits is fed the same `seq` output on the pinned Node 24.22.3, without sockets or a terminal host. Bundled, it is byte for byte the same right after #86051 and at `7ed1b2694ea`, so later commits cannot change this number.

`old` = `9bb20dbc2fe`, `before` = just before #86051, `after` = #86051, `same` = a copy of `after` (control). `noP`, `noI`, `noB`, `noD` = `after` with one part of #86051 put back: the escape sequence parser, the input handler with its buffers, the line storage, the daemon's and shared scanners.

4 jobs on x64 and 2 on arm64, 30 rounds, random order in each round, pieces of 300 and 1000 characters. Number: processor time per megabyte, paired by round against `after`, median per job, then mean over the x64 jobs with a 95% t interval (3.182). arm64 is only reported.

- `same` must be within 0.7% of `after`, otherwise **no answer**.
- A step (`old` to `before`, `before` to `after`) **costs** when its interval is wholly above 0 and its mean is at least 1%, at either piece size.
- A part **is the cause** when putting it back lowers the time with its whole interval, by at least half of the step `before` to `after`.

This finds the cost inside the daemon. It does not prove that this cost is the whole of the ~1 ms.
