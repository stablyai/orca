# 028ed5d5352 (#89382) against main: NOT PASSED

Judged once, 2026-12-30, under `RULE.md` and `RULE-NEXT.md`. Terminal rows: second stage, run 52666082423, 32 of 32 jobs, no empty or missing pass. Bun `parse linkrow` on Windows: run 52601765103 (`FAILED-MEASUREMENT.md`). Servers: 52601764927. Window: passed in the first stage. Memory of the terminal alone: no row over its limit in the first stage. All numbers: `second/`.

## Real losses (WORSE)

| Platform  | Bun                                                                | Node as shipped                                                                     | Desktop                                                    |
| --------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| macOS     | snapshot logs +3.1%, snapshot linkrow +1.0%, restore linkrow +2.6% | snapshot marks +4.1%                                                                | read marks +1.5%, read linkrow +3.7%, resize logs +3.3%    |
| Windows   | none                                                               | snapshot logs +7.6%, snapshot wide +8.2%, snapshot linkrow +11.6%                   | parse linkrow +1.7%                                        |
| Linux x64 | parse logs +1.0%                                                   | parse marks +4.1%, snapshot wide +9.4%, snapshot tui +1.7%, snapshot linkrow +11.3% | read tui +1.1%, parse linkrow +1.4% (doesn't block, below) |
| arm64     | snapshot logs +7.1%, restore linkrow +1.9%                         | snapshot logs +3.6%, snapshot marks +6.4%, snapshot wide +10.8%, snapshot tui +4.0% | none                                                       |

Desktop, `MERGE-DESKTOP.md`: the whole pass is within +2% on all four platforms (point 1 met). Point 2 excuses only `parse linkrow` on Linux x64, a moved collection. The other five desktop rows block.

## Unanswered (they block, `DECISION-UNANSWERED.md`)

- macOS, Node: parse marks, snapshot wide, restore wide, parse tui, snapshot tui, snapshot linkrow, restore linkrow
- Linux x64, Bun: snapshot logs, parse wide, snapshot linkrow, resize logs; Node: snapshot logs
- arm64, Bun: parse seq; Node: snapshot linkrow
- Servers, x64: Bun, memory of the idle server

`snapshot linkrow` on Node, macOS, is +14.9% [+11.9, +17.9], but its control was too noisy, so by the rule it is unanswered, not WORSE. The same row is WORSE on Windows and Linux x64.

## Switched-off Node fast path, on its own: NOT PASSED

- WORSE: Windows snapshot marks +3.4%, snapshot wide +8.5%, parse linkrow +1.1%, snapshot linkrow +14.6%; Linux x64 snapshot marks +7.8%; arm64 snapshot marks +5.0%, snapshot wide +5.6%
- Unanswered: macOS snapshot marks, snapshot wide, restore wide, parse tui, snapshot tui, restore tui, resize logs; Windows snapshot logs; Linux x64 snapshot wide, snapshot linkrow; arm64 restore wide, snapshot linkrow

## Would parser or options alone touch a losing row?

Yes, some. The evidence is weak: main plus one part each was measured only on Linux and with the older head e7716683701 (run 52392975064; its parser and options files are the same as in 028ed5d5352), not judged, and among several hundred comparisons a few are chance.

- **Parser alone** cost on Bun snapshot logs (x64 +3.8%, arm64 +3.1%), Bun parse logs (x64 +2.0%), Bun parse seq (arm64 +2.9%) Node snapshot linkrow (x64 +7.1%) and Node snapshot wide (x64 +14.7%). On the two Node rows identical builds were 6% and 10% apart, so those say little.
- **Options alone** cost on Bun snapshot logs (x64 +2.3%, arm64 +1.1%), Bun parse logs (x64 +0.8%), Bun parse seq (arm64 +3.4%), Bun snapshot linkrow (arm64 +4.3%; it loses on macOS) and Node snapshot marks (arm64 +3.6%).
- **Neither** showed a cost on a losing desktop row, on Bun restore linkrow, or on Node parse marks and snapshot tui. That is no proof of none.
- macOS and Windows: no usable answer. The parts were measured there only for Node, on 1 or 2 machines (52612086486), and that is too noisy.

So a PR with only the parser or only the options isn't shown to be free of these losses.
