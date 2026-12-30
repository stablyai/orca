# Growth trigger for the idle hand-back: closed, 2026-12-30

**Not shown to be safe. That is not the same as shown to be worse:** no judged run took place, so nothing here says the change costs anything.

The change is kept on `nwparker/idle-trim-growth` (`742a7ba1adc` growth trigger, `230c8b82f69` pause check on both triggers). There is no PR. It concerned the managed Node server only; the terminal daemon and the Bun server were never part of it. #94170 stays the way to lower memory on Node servers.

## Why it was closed

RULE.md asks that private memory after a long idle is not above main's in any session shape, 5 clients included. The noise run (52635165382: main against two copies of itself, 11 shapes, x64 and arm64, 22 of 22 jobs) showed that this can't be answered with the 6 sessions per shape the rule allows:

| Server's private memory at minute 60                 | x64           | arm64         |
| ---------------------------------------------------- | ------------- | ------------- |
| Difference between identical builds (standard dev.)  | 10.0 MB       | 10.7 MB       |
| Limit per shape (2%)                                 | 6.3 to 7.1 MB | 6.0 to 7.4 MB |
| 95% interval with 6 sessions                         | ±10.5 MB      | ±11.2 MB      |
| Sessions per shape for an interval of half the limit | about 42      | about 51      |

That is about 1,000 one-hour jobs. The daemon's memory would need about 9 and 13 sessions per shape. Judging all shapes together would have worked with 4 sessions each, but it could hide a small loss in one shape, which is what the row is there to find. The rule was not loosened.

## What is known

- **One local session, not judged** (one client, long chat answers, x64, 46 minutes, main beside the change): private memory 267 against 323 MB at minute 24 and 271 against 343 MB at minute 44. Processor time 10.83 against 10.81 s. The change handed back at minutes 2.0, 10.3 and 26.8, each time in a pause, and not again in the 19 minutes after. One session proves neither the gain nor the absence of a loss.
- **A forced hand-back while keys and requests run without a pause** (main): x64 median 7.1 ms, longest 25.4 ms; arm64 median 6.6 ms, longest 17.9 ms. Something that overlaps one waited up to about 19 ms longer.
- **Main in the noise run** handed back once, about 2 minutes after its start, in 9 of 11 shapes. A second one came only in chat with 5 clients on x64 and in steady output with 5 clients.
- The overlap rate, the pause rule and the delays were never judged for the change.

## What would make it worth reopening

- A quieter measure than private memory at minute 60, one on which two identical builds agree to about 4 MB (standard deviation of a difference) or better. Six sessions per shape would then give an interval of about ±4 MB, inside the limit; half the limit needs about 3 MB.
- Real reports of Node servers that keep growing.

Ready for that case: the rule and its judge (`RULE.md`, `judge.py`), 33 one-hour recordings of real desktops against one server (`timelines/`), the replaying sessions (`session.mjs`, `scratch-growth.yml`) and the noise figures (`NOISE.md`). A new attempt needs its own rule, committed before its runs.
