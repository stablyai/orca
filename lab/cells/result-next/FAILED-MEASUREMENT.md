# Failed measurement: second stage of the terminal rows, run 52601765103

The runner splits its list of rows at commas; `run.json` joined them with line breaks. So the programs started, matched no row and wrote empty passes. All 32 jobs ended as successful, and `judge.py` counted passes but not rows, so it said COMPLETE. Its "passed" for macOS and both Linux platforms was empty and is not a result.

**One row was measured:** Bun `parse linkrow` on Windows, whose list had only one name. It passed, stands, and is not measured again.

For every other row there is no number at all, so measuring them now is their first second stage, not a second look. Written before the repeat starts; rows, limits, rounds and the verdict are unchanged. New: `run.py` stops a job whose passes lack a row, and `judge.py` refuses a second stage in which a row of the first stage's list is missing (`--want`). The corrected lists were tried locally with copies of main. The repeat is run 52666082423; the coordinator confirmed it on 2026-12-30, while it was running.

Not affected: the first stage, the traced run (52601812368, no row list) and the servers (52601764927). The servers' second stage was complete and was judged on 2026-12-30: arm64 passed; x64 has one unanswered row (`second/server-x64.txt`).
