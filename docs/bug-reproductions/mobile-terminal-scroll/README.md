# Mobile scrolling over a long connection

[Issue #86677](https://github.com/stablyai/orca/issues/86677) · [Original investigation](./investigation.md) · [Before and after data](./paired.csv) · [Interactive timeline](./traces.html)

**The CLI decides what to show in a full-screen terminal.** Each swipe sends wheel input to the computer, which scrolls and draws a new screen. The old sender could use all eight outstanding slots in the first half of a drag. It waited for replies, then sent up to twelve reports together. On the first swipe, opening ordered input could take longer than the 250 ms lifetime of a wheel report. Three short moves could disappear entirely.

An ordinary terminal already has its scrollback. Chat already has the loaded part of the transcript. Both can move locally. For Claude Code and OpenCode sessions with a readable transcript, use the **Chat** button to read history and **Terminal** to return to the interactive CLI. This keeps the existing default view and avoids transcript requests just for opening a terminal.

The [original measurements](./investigation.md#what-can-be-attributed-to-relay) reproduced the stall with a delayed direct connection and with a local Relay forwarder at equal delay. A deployed relay can still add distance or congestion. We did not measure a production session or the reporter's handset.

## What changed on the phone

Each link includes a comparison against its own parent. The original paired measurements compare [the original mobile page at 1c49956](https://github.com/stablyai/orca/tree/1c499562cd9b0f1654f6252a00d554eec5582e31) with [all seven changes at fe57967](https://github.com/stablyai/orca/tree/fe57967da9f21c2bef33755077c083b8cb4f54d4). Both use the same host and bridge behavior. The [recheck before landing](#recheck-before-landing) uses a newer baseline and includes the fixes from review.

| Change                                                                               | Effect                                                                                                                                   | Trade-off                                                                                               |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [1. Pace wheel input](https://github.com/stablyai/orca/pull/87865)                   | Prepare ordered input on the visible terminal. Spread batches over measured reply time. Cancel queued movement when the user brakes.     | One earlier open on capable hosts. Smoother CLI redraws can cost more bytes.                            |
| [2. Put Chat in the header](https://github.com/stablyai/orca/pull/87889)             | One tap in either direction. Chat uses local rows and keeps an input-only terminal lease.                                                | The first transcript still needs a snapshot. Chat represents messages and omits some full-screen state. |
| [3. Keep OpenCode pages](https://github.com/stablyai/orca/pull/87912)                | Retain verified overlap and check older rows after replacements, including replies shortened by the byte limit.                          | Checking deep history can be expensive. Older edits can be stale during the check.                      |
| [4. Pace older reads](https://github.com/stablyai/orca/pull/87948)                   | Account for rows already loaded. Request about a second of travel ahead, bounded to 1½–10 screens.                                       | A fast fling can outrun the first page.                                                                 |
| [5. Start local scrolling sooner](https://github.com/stablyai/orca/pull/87966)       | Let xterm see the first row before its next paint. Accumulate the remaining steps and correct rounding at whole rows.                    | Slightly more synchronous work on the first input.                                                      |
| [6. Preserve position through deletion](https://github.com/stablyai/orca/pull/88010) | Recognize a matching ordered subset of the OpenCode tail. Verify the older prefix.                                                       | Ambiguous replacements still reset the window.                                                          |
| [7. Group OpenCode redraws](https://github.com/stablyai/orca/pull/88051)             | Use a 54 ms target for confirmed OpenCode sessions. Keep the 32 ms target for Claude Code, whose acceleration depends on report spacing. | Coarser motion on some links.                                                                           |

### Original paired bundle size

Both release manifests list 232 assets. The uncompressed total grew from 18,942,091 to 18,950,292 B. Summing each asset's Brotli size where present gives 6,636,859 → 6,639,200 B. The iOS test shell used the plain HTML entry and grew by 2,342 B. An update can transfer more than the size difference. The 23 assets with new content hashes total 1,452,196 B with Brotli where available. These sizes exclude the manifest, source maps and transfer overhead.

## Full-screen terminal

The following warm drags use the Android release page and actual CLI processes. Each drag sent 24 reports. Times measure changes to visible numbered results in the DOM. They exclude display scanout. Open [traces.html](./traces.html) locally to inspect the first pair on one time axis. The file embeds all 46 runs and works offline.

Medians of three uncapped runs per build per CLI at 320 ms added round trip. The order was before/after, after/before, before/after. These are small samples. Each cell summarizes the same three gestures independently.

| Warm interaction            |     Claude Code |        OpenCode |
| --------------------------- | --------------: | --------------: |
| First visible change        |    334 → 332 ms |    337 → 337 ms |
| Longest gap between changes |     215 → 50 ms |     230 → 68 ms |
| Visible changes             |          7 → 14 |          7 → 10 |
| Numbered results moved      |         37 → 81 |         50 → 50 |
| Largest wheel batch         |  12 → 3 reports |  12 → 4 reports |
| Last change after movement  |    333 → 347 ms |    367 → 368 ms |
| Framed output               | 5,141 → 7,743 B | 9,758 → 7,746 B |

The first visible change on a warm full-screen terminal still takes about a round trip. In the first 320 ms pair, Claude Code went from 7 to 14 visible changes. Its largest batch fell from 12 to 3 reports. OpenCode went from 7 to 11 visible changes and from 12 to 4 reports in the largest batch. All four drags sent 24 reports.

### Slow links and incoming output

One paired observation per condition. The final column measures time after the last finger move. The first two rows correspond to the first 320 ms pair above. Byte counts use compressed terminal framing.

| CLI and added round trip                         | Framed output, B | Longest pause, ms | Results moved | Last change, ms |
| ------------------------------------------------ | ---------------: | ----------------: | ------------: | --------------: |
| Claude Code, 320 ms                              |    5,292 → 7,743 |          200 → 50 |       39 → 81 |       333 → 347 |
| OpenCode, 320 ms                                 |    9,758 → 7,746 |          213 → 67 |       50 → 50 |       356 → 354 |
| Claude Code, 320 ms at 250 kb/s                  |    5,159 → 7,743 |          200 → 65 |       39 → 81 |       359 → 364 |
| OpenCode, 320 ms at 250 kb/s                     |    8,654 → 7,746 |           99 → 67 |       50 → 50 |       385 → 371 |
| Claude Code, 320 ms at 125 kb/s                  |    5,158 → 7,601 |           92 → 67 |       39 → 71 |       402 → 528 |
| OpenCode, 320 ms at 125 kb/s                     |    8,654 → 8,459 |           71 → 87 |       50 → 50 |       584 → 552 |
| Claude Code, 320 ms with jitter                  |    4,970 → 6,046 |          217 → 95 |       37 → 35 |       336 → 359 |
| OpenCode, 320 ms with jitter                     |    8,567 → 8,515 |         221 → 150 |       50 → 50 |       365 → 358 |
| Claude Code, 100 ms at 250 kb/s, repeated output |  12,193 → 12,984 |           62 → 66 |       35 → 54 |       213 → 243 |
| OpenCode, 100 ms at 250 kb/s, repeated output    |  17,912 → 17,126 |           68 → 66 |       50 → 50 |       348 → 309 |
| Claude Code, 100 ms at 250 kb/s, varied output   |  28,380 → 28,373 |          96 → 114 |       24 → 33 |       642 → 608 |
| OpenCode, 100 ms at 250 kb/s, varied output      |  34,430 → 33,391 |         133 → 110 |       50 → 50 |       811 → 806 |
| Claude Code, loopback                            |  11,990 → 11,457 |           45 → 51 |       75 → 75 |         44 → 59 |
| OpenCode, loopback                               |  20,476 → 20,476 |           50 → 49 |       50 → 50 |         57 → 63 |

Varied output compressed poorly. The simulated queue peaked at 472 ms for Claude Code and 616 ms for OpenCode on the new build, even though the added round trip was only 100 ms. Smooth input cannot clear a saturated return path. Claude also accelerated farther during some paced drags. That costs bytes and can feel too fast. A separate [three-drag OpenCode check](https://github.com/stablyai/orca/pull/88051) at 125 kb/s went from 27,207 to 21,140 B, with all 72 reports on both builds. The longest pause rose from 77 to 100 ms.

### First movement, direction changes and controls

The first six rows use a numbered Android screen fixture with 320 ms added round trip. The final two use real CLI processes with a primed input session.

| Interaction                                            |                             Before |                              After |
| ------------------------------------------------------ | ---------------------------------: | ---------------------------------: |
| Three moves on a fresh terminal                        |                     0 of 3 reports |     3 of 3, first change at 333 ms |
| First 24 moves                                         | 19 reports, first change at 655 ms | 24 reports, first change at 329 ms |
| Touch cancel, reports after cancellation               |                                  2 |                                  0 |
| Reversal, reports in the old direction after reversing |                                  4 |                                  0 |
| Two-pixel reversal, old reports for touch / wheel      |                              8 / 8 |                              0 / 0 |
| Escape to dispatch during a drag                       |                             179 ms |                               5 ms |
| Claude Code, reports sent after tapping to stop        |                                  6 |                                  0 |
| OpenCode, reports sent after tapping to stop           |                                  5 |                                  0 |

Android system swipes gave a separate check with platform momentum. At 320 ms in two attempts per CLI, Claude Code moved 46–48 numbered results before and 95–98 after. OpenCode moved 48 on both builds. The updated phone sent zero reports after the stop tap in all four attempts. Already dispatched reports still changed the screen 208–311 ms after the tap.

On reconnect, the page opened a new ordered session and sent the first key with sequence one. The legacy fixture opened no session and sent both keys without sequence numbers. Leaving the terminal stopped queued input. The production ledger preserved the order of ten writes, including paste, through the separate sender exercise.

### Did the input reach the process?

A second Android pass sent each open and write through the production [input handlers](../../../src/main/runtime/rpc/methods/terminal/terminal-send-method.ts), request schemas and [sequence ledger](../../../src/main/runtime/rpc/methods/terminal/terminal-input-sequence-ledger.ts). A temporary PTY adapter returned a receipt only after the operating system accepted the bytes. The fixture used one synthetic device, viewport driver and PTY binding. It accepted only the seeded wheel sequences and Escape. Pairing, resuming slept agents, other host services and the subscription transport were fixtures.

Each build and CLI ran a short initial gesture, drag, brake and Escape in that order at 320 ms. All 113 dispatched writes had consecutive sequence numbers with exactly matching PTY data and byte counts. One write can include several reports. The totals include Escape. Some input expired or was canceled on the phone before dispatch.

| Handler check                       | Claude Code |    OpenCode |
| ----------------------------------- | ----------: | ----------: |
| First gesture, reports out of three |       0 → 3 |       0 → 3 |
| Warm drag, reports out of 24        |     24 → 24 |     24 → 24 |
| Warm drag, longest gap              | 201 → 50 ms | 217 → 67 ms |
| Reports sent after braking          |       5 → 0 |       5 → 0 |
| Escape to dispatch                  |  172 → 2 ms |  168 → 1 ms |
| All writes accepted at the PTY      |     30 → 32 |     30 → 21 |

## Local reading

### Ordinary terminal scrollback

| Local input with 320 ms of simulated request delay     |     Before |      After |
| ------------------------------------------------------ | ---------: | ---------: |
| Android touch, median of five first changes            |      20 ms |       3 ms |
| Android wheel, median of five first changes            |      24 ms |       8 ms |
| WebKit wheel, median of five first changes             |      26 ms |       7 ms |
| Android, 48 steps in 24 frames, median / p95           | 33 / 36 ms | 16 / 19 ms |
| WebKit, 48 steps in 24 frames, median / p95            | 33 / 35 ms | 17 / 19 ms |
| Android, longest synchronous wheel handler in that run |     0.2 ms |     0.5 ms |
| Android, rows moved by a burst of 12 steps             |         11 |         12 |

Both builds rendered all 48 steps in 24 changes on both engines. Android held the reading position 21 rows back while new output arrived, followed the end after returning and sent no wheel reports. These timings measure the first changed DOM row. They can fall below the time between display frames.

### Chat

One Android run per agent at 320 ms added round trip. The older menu path includes the time automation needed to click the second button.

| Reading flow                              |   Claude Code |      OpenCode |
| ----------------------------------------- | ------------: | ------------: |
| Taps into Chat / back to Terminal         | 2 / 2 → 1 / 1 | 2 / 2 → 1 / 1 |
| First tap to first messages               |  883 → 495 ms |  766 → 442 ms |
| Cached reopen                             |   498 → 27 ms |   357 → 50 ms |
| First scroll event, 292 px drag           |    18 → 17 ms |    17 → 18 ms |
| First scroll event while refresh was held |    16 → 16 ms |    17 → 17 ms |
| Terminal writes during local scrolling    |         0 → 0 |         0 → 0 |
| Extra history bytes for a 292 px peek     |    16,879 → 0 |    13,434 → 0 |
| Time stuck at the edge at five screens/s  |      0 → 0 ms |      0 → 0 ms |

The first page holds up to 40 messages. A follow-up normally asks for 60. Both builds crossed an OpenCode delay sequence of 30, 800 and 330 ms at five screens/s without blocking. A four-row partial history filled once. An eight-row complete history needed no more reads. The large-message peek saved 39,624 B. A structured chat still moved 292 px with no extra reads.

- **Fling distance.** Three Android gesture pairs with real-time input scheduling traveled 1,696–1,750 px before and 1,248–1,788 px after. Release timing varied. With a fixed 460 px drag over 105 ms and release at 108 ms, both builds traveled 2,975 px in both orders, including native momentum. The 800 ms page delay was unchanged. The phone fetched one older page instead of two.
- **Fastest scroll.** At eight screens/s and 1 ms per read, neither build blocked. At 800 ms per read, both ran out of the initial 40 messages. The median time blocked in three runs was 467 ms before and 473 ms after. Starting an earlier speculative read for every viewer would cost data even when they stay at the end.

### Changes while reading

Android started at OpenCode message 98, y = 204 px, with two earlier pages loaded. Each row below starts a fresh comparison. The count includes the final verification read. Bytes include incoming transcript frames and page results. In the old window a reset usually showed message 121 and changed the scroll offset by 2,040 px. For a deletion, the browser can adjust the offset by one row to keep the same message on screen.

| Change                        | Before        | After                      | Additional reads | Transcript JSON, B |
| ----------------------------- | ------------- | -------------------------- | ---------------: | -----------------: |
| Edit 160                      | Lost 98       | 98 at y = 204              |            2 → 1 |    35,795 → 35,748 |
| Reopen                        | Lost 98       | 98 at y = 204              |            2 → 1 |    35,772 → 35,725 |
| Delete 144                    | Lost 98       | 98 at y = 204              |            2 → 1 |    35,540 → 35,493 |
| Delete 144, OpenCode 2 schema | Lost 98       | 98 at y = 204              |            2 → 1 |    36,971 → 36,924 |
| Delete 98                     | Jumped to 121 | Stayed at 97, removed 98   |            2 → 1 |    35,526 → 35,479 |
| Delete 98 while away          | Jumped to 121 | Returned to 97, removed 98 |            2 → 1 |    35,523 → 35,476 |
| Four edits                    | Lost 98       | 98 at y = 204              |            8 → 1 |   143,186 → 62,811 |
| Claude Code append            | 98 at y = 204 | 98 at y = 204              |            0 → 0 |          337 → 337 |
| Claude Code reopen            | 98 at y = 204 | 98 at y = 204              |            0 → 0 |          483 → 483 |

An OpenCode replacement can verify only the part that overlaps the newest messages. A deleted older row can remain visible until verification finishes. Mobile schedules a check on reopen or after 1.5 seconds of quiet, with a scheduling limit of five seconds during continuous updates. Only one read chain runs at a time, with a 15-second budget. In these original builds an invalid or rejected page dropped the unverified history. The [final reader](#losing-the-reading-position-after-an-incomplete-refresh) keeps those rows through an incomplete check. In Chromium, delaying the read for 1.75 seconds across a reset, a view switch or an append preserved the newer state.

In a separate Chromium check with the SQLite watcher, I removed 98 and edited 160. I kept editing 160 as new messages continued to arrive every second through message 167. Mobile requested a check during the updates. By the sixth update the deleted message was gone, its neighbor remained visible, and the latest message arrived. Including the final check, older reads went from 16 to 2 and transcript payloads from 289,806 to 130,550 B.

The largest device fixture did not complete reliably. The byte-limit check therefore ran **in process** with the actual SQLite reader, RPC page bound, bridge splitter and reassembler. Asking for 120 older rows returned 68. An early version kept 108 messages including the last 40. The follow-up fetched the remaining 52 and kept all 160. A separate device check with a 12-row cap took ten reads and retained message 98. The multi-megabyte Android bridge path remains unverified.

## Native iOS simulator

Both release pages ran inside the iOS Orca web shell. The test app supplied a synthetic bridge with 320 ms replies, an 80-message transcript and a 40-message opening window. A separate strip showed the chosen build, wheel reports and history reads. Those controls are absent from the shipping page.

| Same action in both builds                                        | Before                             | After                              |
| ----------------------------------------------------------------- | ---------------------------------- | ---------------------------------- |
| 11 swipes in OpenCode Chat, let momentum stop, delete message 144 | Messages 91–96 jumped to 119–125   | 94–99 stayed in place              |
| OpenCode terminal swipe after returning from Chat                 | 12 reports in 4 sends              | 15 reports in 5 sends              |
| Four swipes in Claude Code Chat                                   | One older page, zero wheel reports | One older page, zero wheel reports |
| Return to Claude Code Terminal                                    | Displayed results 240–263          | Displayed results 240–263          |
| Local buffer swipe                                                | 235 → 221, zero wheel reports      | 235 → 221, zero wheel reports      |

The deletion test ran in both orders. To separate momentum from the replacement, wait for two matching captures before deleting the message and check again after the second history read. In the second pair the sampled transcript area on the new build was pixel-identical through the deletion. This check compared grayscale pixels every seven columns and five rows inside the message list, excluding controls. The screenshots in the final PR show the settled pair. The mobile OS controlled touch timing and momentum. Report counts include that variability.

## Browser checks

The same [browser command](#repeat-the-browser-benchmark) ran on both builds with a fixture host. These results use line-wheel events, a 390 × 844 viewport and one simulated redraw per send. The real CLI and Android measurements above used different input and rendering paths. Each time below is in milliseconds. The last two columns use the initial Chat action for Claude Code and the OpenCode edit scenario. [All browser observations](./browser.csv) include a separate deletion scenario.

| Browser and added round trip | Claude Code, longest gap | OpenCode, longest gap | Local, first change | Open Claude Chat | Open OpenCode Chat |
| ---------------------------- | -----------------------: | --------------------: | ------------------: | ---------------: | -----------------: |
| Chromium, 320 ms             |                 208 → 61 |              207 → 67 |              15 → 1 |        762 → 479 |          750 → 479 |
| WebKit, 320 ms               |                 217 → 66 |              217 → 69 |             34 → 12 |        875 → 725 |        1,038 → 739 |
| Chromium, 0 ms               |                  19 → 19 |               18 → 18 |              13 → 1 |        471 → 158 |          685 → 157 |

In all four 320 ms reversal cases, the old page sent eight reports in the original direction after the two-pixel correction. The last one left 83–91 ms after the correction. The updated page sent zero. Both pages could still draw results from earlier sends.

### Recheck before landing

I rebuilt [04a9373](https://github.com/stablyai/orca/tree/04a93730b7ab4273d3c7b64b961cf1947fd531c0) with the newer terminal dependency patch. For the second build I replaced only the 25 files changed by these PRs under `mobile/` with the versions from [8ea95bc](https://github.com/stablyai/orca/tree/8ea95bcadbabb4bc388ed814b67d5257620f87cf/mobile). This includes the check for a return to the shell, the keyboard guard, the refresh deadline fix and the fixes for late or incomplete reads after an OpenCode deletion. Both builds used the same dependencies. The baseline rebuild reproduced all 232 asset hashes. Total bytes rose from 19,085,532 to 19,094,572. With Brotli where available the total grew from 6,678,574 to 6,681,072 B. The 23 changed assets total 1,460,373 B at that compression.

Each cell below comes from one run per build using the fixture host. The final column lists Claude Code first, then OpenCode.

| Browser and added round trip | Reports out of 24, each agent | Claude Code, longest gap | OpenCode, longest gap | First change, updated build |
| ---------------------------- | ----------------------------: | -----------------------: | --------------------: | --------------------------: |
| Chromium, 0 ms               |                       24 → 24 |               18 → 18 ms |            19 → 19 ms |                    4 / 2 ms |
| WebKit, 0 ms                 |                       24 → 24 |               34 → 33 ms |            36 → 18 ms |                   9 / 10 ms |
| Chromium, 320 ms             |                       24 → 24 |              203 → 61 ms |           207 → 68 ms |                323 / 323 ms |
| WebKit, 320 ms               |                       24 → 24 |              218 → 66 ms |           217 → 83 ms |                341 / 342 ms |
| Chromium, 650 ms             |                        8 → 24 |              19 → 100 ms |           18 → 101 ms |                652 / 653 ms |
| WebKit, 650 ms               |                        8 → 24 |              17 → 101 ms |           19 → 116 ms |                672 / 671 ms |

At 650 ms, the old page sent the first eight reports and dropped the rest. Its short gaps cover only the part that moved. The updated page completed the drag. With 320 or 650 ms added, all eight short swipes went from zero to three reports. With no added delay, both builds delivered all three short reports and all 24 drag reports. At 320 ms, reversing direction stopped all old-direction sends after the correction. The old page sent eight after the correction. At 650 ms, the updated page sent 11–12 of the 16 reports before the turn and none after. With zero added delay, both pages stopped at the turn. Frame scheduling varies between runs, so the single WebKit pair at zero delay cannot establish a speedup. Local scrolling sent no wheel input. The updated page kept message 98 at y = 230 px after edits and deletions.

I also built [main at 8ea95bc](https://github.com/stablyai/orca/tree/8ea95bcadbabb4bc388ed814b67d5257620f87cf) after all seven changes landed. In both browsers the home-to-terminal and native Chat journeys passed, along with all six measurement scenarios at 320 ms. Both agents moved all three and all 24 rows. The longest gaps for Claude Code and OpenCode were 63 and 68 ms in Chromium and 67 and 68 ms in WebKit. Neither browser sent any old-direction reports after a correction. Message 98 stayed at y = 230 px through both the edit and the deletion.

### Opening cached history with the reply held

I used a separate local probe with the same 320 ms fixture. The command below covers the first open. To measure a reopen, follow these steps. Open Chat once, scroll 130 px, return to Terminal, then reopen twice. On each reopen, withhold the new transcript snapshot. Start timing on the first click, including the menu on the old page. On each animation frame, check for an on-screen report with a visible layout box whose midpoint hits the transcript scroller. Hidden text can be in the DOM before the reader can use it. These are browser interaction times and exclude physical display latency.

| Browser and agent     | First open, ms | First reopen, ms | Second reopen, ms |
| --------------------- | -------------: | ---------------: | ----------------: |
| Chromium, Claude Code |      768 → 475 |         464 → 22 |          432 → 19 |
| Chromium, OpenCode    |      765 → 473 |         432 → 23 |          448 → 21 |
| WebKit, Claude Code   |     1015 → 722 |         463 → 47 |          463 → 42 |
| WebKit, OpenCode      |     1053 → 725 |         461 → 44 |          462 → 47 |

All eight reopens on each build let me move another 130 px before releasing the reply. The scroll position survived synchronization. Neither build sent wheel input. The shortcut removes the menu delay. A first open without cached history still waits for the computer.

### Additional checks

- I drove the actual local scroll code with a controlled animation-frame queue, 15 px cells and scales of 0.67, 0.93, 1.1 and 1.23. Send 3, 12 or 24 whole-row events in one frame and reverse the same distance on the next frame. Test both directions. At the turn, the old code missed the expected row in 10 of 24 sequences. The new code hit all 24. Both returned to the start. I also checked partial rows, reversing at either boundary, cancellation and teardown.
- With a 236 px keyboard inset, tap Chat and change tab status during dismissal. Keep the tab and terminal IDs fixed. The initial shortcut could open Chat after retirement, loss of confirmation, pane sleep or a change of session ID. With the guard, none of the four cases started a transcript subscription. In Chromium and WebKit, an ordinary status change still opened Chat and a reader could return to Terminal after retirement.
- Send twelve OpenCode edits one second apart and shorten the replacement window by one row each time to simulate a byte cap. Before the deadline fix, neither browser refreshed the retained rows until the edits stopped. After the fix, both refreshed after 5,001–5,003 ms and 10,001–10,004 ms and once more after settling. Message 98 stayed at y = 230 px. In a separate in-process check, a late response that overlapped a newer replacement could no longer overwrite it.

### When latency changes during a swipe

I compared the phone input sender in [#88010](https://github.com/stablyai/orca/pull/88010) with the OpenCode pacing in [#88051](https://github.com/stablyai/orca/pull/88051). I used a simulated clock and ordered replies.

For a control, I sent 24 wheel reports at 60 Hz with a fixed 320 ms delay. All 24 reached the simulated transport in 13 requests before and nine after. With the new pacing, the final request left at 432 ms. When I pressed Enter at 389 ms, the sender flushed that last batch at 389 ms ahead of the key. Canceling at 389 ms instead left the last send at 378 ms. With zero delay both senders used 24 requests. At 650 ms both used eight. All three short swipe reports reached the simulated transport at each delay on the updated sender.

Send one wheel report per frame at 60 Hz for 90 frames, then type a letter at 1,490 ms and Enter at 1,495 ms. Change the reply delay every 500 ms. Each report expires after 250 ms in the queue. The table counts reports sent and the number of requests that carried them. It measures dispatch, not a screen update or network round trip.

| Delay in each half-second, ms | Reports sent out of 90 | Wheel requests |
| ----------------------------- | ---------------------: | -------------: |
| 320 / 650 / 320               |                80 → 85 |        31 → 22 |
| 30 / 650 / 30                 |                74 → 73 |        49 → 46 |
| 650 / 80 / 320                |                90 → 90 |        28 → 27 |
| 320 / 1,300 / 320             |                67 → 67 |        28 → 18 |

I repeated each case with a reversal at 750 ms. Neither sender dispatched a queued report in the old direction after the turn. All eight pairs sent the letter and Enter exactly once, in order, at their scheduled times. Without the OpenCode hint, the two senders produced identical requests at identical times. A sudden slowdown can still expire parts of a long swipe. In the second pair the updated sender lost one more report.

### After OpenCode exits

The host can retain a session ID to reopen history after the shell takes over the terminal. That ID alone caused the phone to keep grouping wheel reports for OpenCode. I compared builds just before and after the input handler started using the same running-agent check as the mobile keyboard. The shortcut still uses the session identity.

With a 320 ms round trip, I sent 24 reports at 60 Hz in each of four states. I kept the OpenCode session ID and varied the tab title and status. The table shows the median of the first four gaps between requests seen by the fixture for one swipe in each state. A PowerShell title here means the path to pwsh.exe supplied by the fixture.

| Engine          |    Done, zsh | Done, PowerShell | Done, OpenCode | Working, zsh |
| --------------- | -----------: | ---------------: | -------------: | -----------: |
| Chromium        | 58 → 38.5 ms |     52.5 → 38 ms |     53 → 51 ms |   52 → 51 ms |
| WebKit          |   57 → 38 ms |     58.5 → 37 ms |     52 → 53 ms | 57 → 58.5 ms |
| Android WebView | 53.5 → 42 ms |       53 → 41 ms |   58.5 → 53 ms |   52 → 58 ms |

All 24 swipes delivered 24 reports and moved 24 rows each. A completed turn in a live agent kept the OpenCode rate. Only the completed turns with a shell title returned to the ordinary rate. A custom tab name can obscure the underlying title. The phone does not have an authoritative process exit signal for that case.

### Android WebView recheck

I loaded the original page and the candidate before the fixes for late replies into an isolated WebView 124.0.6367.219 on the headless Android 15 emulator. The browser reported a 391 × 845 CSS pixel viewport at 2.625 device pixels per CSS pixel. A temporary Activity hosted the page. The fixture handled the shell bridge and sent one redraw per request. Each row is one pair using line-wheel events. These measurements are separate from the real CLI runs above.

| Full-screen fixture | Short swipe out of 3 | Drag out of 24 | First change, ms | Longest gap, ms | Reports sent after reversal |
| ------------------- | -------------------: | -------------: | ---------------: | --------------: | --------------------------: |
| Claude Code, 320 ms |                0 → 3 |        24 → 24 |        332 → 340 |        200 → 84 |                       8 → 0 |
| OpenCode, 320 ms    |                0 → 3 |        24 → 24 |        330 → 340 |        199 → 83 |                       8 → 0 |
| Claude Code, 650 ms |                0 → 3 |         8 → 24 |        659 → 664 |        51 → 101 |                       0 → 0 |
| OpenCode, 650 ms    |                0 → 3 |         8 → 24 |        670 → 659 |        51 → 101 |                       0 → 0 |

At 320 ms the first change was 8–10 ms later in these two pairs, while the longest pauses fell by about 116 ms. At 650 ms the old build stopped sending after the eighth report. In normal scrollback at 320 ms, the first change on the 24-row drag went from 31 to 11 ms. Both builds moved all 24 rows locally.

I ran a second control before the last change to incomplete history reads. At zero added delay, both Android builds delivered all three short reports and all 24 long ones for both agents. At 320 ms the updated terminal took 342 ms for Claude Code and 339 ms for OpenCode to move. Its longest gaps were 68 and 99 ms respectively. At 650 ms it delivered all 24 reports for each agent. Local scrollback first moved at 10 ms on the updated build with 320 ms of simulated delay, with no wheel input sent to the host.

The short OpenCode peek moved 293 px. The old build read 12,200 extra bytes and the updated build read zero. The edit moved message 98 from y = 231 to −2,028 px on the old build and left it at 231 px on the new one. After deleting message 144, the position changed from 230 to −1,940 px on the old build and stayed at 230 px on the new one.

I repeated the held-reply probe from above on the emulator. The first Claude Code open took 859 → 499 ms. The first OpenCode pair was slower at 852 → 923 ms. Two more pairs in alternating order took 820 → 505 and 844 → 519 ms. The three-pair median was 844 → 519 ms. On eight cached reopens per build, the median fell from 501 to 30.5 ms. The ranges were 498–550 and 29–77 ms. All sixteen reopens let me scroll 130–131 px before releasing the next snapshot and kept the position after it arrived. No scroll input went to the terminal.

I repeated the keyboard and moving-window checks on Android. All four obsolete shortcuts stayed in Terminal. A valid switch and return still worked. The older-page checks during twelve edits started at 5,003 and 10,003 ms. Before the deadline fix the first check started after the edits, at 12,509 ms.

One remaining delay showed up with a simulated 236 px keyboard inset. When the fixture reported a zero inset 100 ms after tapping Chat, the phone requested the transcript at 576 ms. With no initial inset, it requested it at 112 ms. The last row appeared in the DOM at 972 and 512 ms respectively. These are single observations with synthetic keyboard events. They suggest measuring the shell keyboard notification and the 450 ms fallback on a physical phone.

### A late page could undo an OpenCode deletion

With a cursor, the phone requests rows strictly before the ones on screen. Without one, it requests a larger copy of the tail, including rows that can still change. A reply captured before a deletion or edit could overwrite that update even if the first ID still matched.

I used the session reader and stream registry in Node. Load 40 rows, append through row 2,001 to trim the first row, then remove the last two rows to leave room for a page. Hold the page reply, change or delete row 1,998 in a replacement and then release the reply. The original 2,000-row request lost the update in both OpenCode versions. Dropping the reply alone left another problem. A jump to message 1 could incorrectly report it missing.

The first retained OpenCode row carries its database position. The updated phone asked for up to two rows before row 2. A concurrent deletion made room for three, so it requested the same range again with a limit of three. Both changes survived in both versions. The jump to message 1 worked in all four runs with the page delivered before or after verification. Nineteen other cases covered edits, deletions, appends, cursor validation and Claude Code paging. If the phone cannot recover a valid position, a replacement starts a fresh window.

In a separate 120 ms fixture, the initial 40 messages started at 121. The host supplied a position on each message but no explicit page cursor. The old 100-row read restored message 125 after a replacement deleted it. Using the first retained row’s position fixed this overlap.

That cursor cannot protect messages outside the live window. I started a read for 60 messages before 121 and held the response. The host deleted 125 and 116. I delivered the replacement, waited for verification of the retained rows to finish, then released the stale page and scrolled farther up. The intermediate build kept 125 deleted but brought back 116. The final reader requested that page again before displaying it. Chromium, WebKit and Android WebView showed 115, 117, 124 and 126 with both deletions intact. The extra request brought the total from three to four including verification and the following page. All three sent zero wheel input to the host.

In 14 in-process cases across the two OpenCode versions I checked concurrent reads, multiple deletions, reset, failure and both orders of arrival. An ordinary edit or append left the pending manual read alone. Confirmed deletions can cause another request within the existing eight-page, 15-second budget.

I repeated the terminal and history checks on the final Android WebView build. At 0, 320 and 650 ms both agents moved all three and all 24 rows. No old-direction reports followed a correction. At 320 ms the first changes took 337 ms for Claude Code and 327 ms for OpenCode. The longest gaps were 83 and 100 ms respectively.

At 320 ms, message 98 stayed at y = 230 px through both the edit and the deletion. The two cached OpenCode reopens took 29 and 30 ms and held position through synchronization. During the moving edit burst the history checks began at 5,002 and 10,006 ms, then at 12,510 ms after the edits stopped.

### Losing the reading position after an incomplete refresh

A failed check for changes to older messages used to act like confirmation that unread rows had disappeared. I reproduced this through the OpenCode and OpenCode 2 readers. Start at rows 41–160, delete 144, then refuse or time out the verification. The list began at 121. Returning only rows 106–120 before refusing the next page moved the start to 106. Neither result included message 98.

I used a separate compiled-page fixture at 320 ms. While reading 98, delete 144 from the live window and 96 from older history. Let the first verification page return 12 rows, then refuse the second. Measure the screen position after that refusal and again after the reader has had time to recover.

| Browser         | Start, before / final build | Before fix, final position | Final build, after refusal | Final build, after retry |
| --------------- | --------------------------: | -------------------------: | -------------------------: | -----------------------: |
| Chromium        |                230 / 230 px |                    −812 px |                     230 px |                   230 px |
| WebKit          |                230 / 230 px |                    −832 px |                     230 px |                   230 px |
| Android WebView |                230 / 230 px |                    −812 px |                     231 px |                   231 px |

The old reader made three reads, including one at the new edge that came too late to keep the reader in place. The final reader kept 96 until the retry confirmed its deletion. It made four reads because the retry split the range into requests for 60 and 59 rows. No terminal input was sent. In an earlier Android run the position shifted by one CSS pixel during recovery.

The reader now publishes only a complete answer. It retries once after five seconds of quiet unless another check takes over. A successful check restores the retry budget. After a second failure, older changes can stay stale until a replacement, reconnect or reopen. I checked eight combinations of overlapping failures and recoveries. Appends alone do not restart failed checks. The regression case fails against the previous reader and covers both an interrupted split read and a verified empty range. I also checked 30 cases across the two providers, including a malformed reply, a second failure, cancellation and a new replacement during verification.

### Large histories and the 2,000-message cap

I ran the phone session reader with the production SQLite readers and RPC page size limit in process. Each database held 160 messages. The first 120 had 148 KiB of text each. The first window and ten manual reads loaded all 160. I then deleted messages 96 and 144. To verify the older history the phone asked for 119 messages before row 120. This exceeded the database reader’s 16 MiB limit before the RPC layer could split the answer. Repeating the same request left 96 visible.

The retry now asks for at most 60 rows per page, the same size as a manual read. Both schemas returned ten pages and kept all 158 surviving messages. The JSON page results totaled 17,902,388 B for OpenCode and 17,899,451 B for OpenCode 2. This checks correctness against both databases. It does not measure transfer over a mobile connection. A slow link can still exceed the 15-second budget. A host change notification naming just the affected rows would avoid most of this work.

I also filled the reader to 2,000 messages, removed one while it was full, and failed both verification attempts. Previously the reader still reported no room for earlier history. It now keeps the host’s answer about remaining history separate from the space on the phone. When another row was available, the next manual read asked for one and returned message 1. When history was complete there was no request. Both providers passed with ordinary pages, pages limited to 30 rows, a live append past the cap and a complete transcript.

## Repeat the browser benchmark

The [opt-in command](../../../config/scripts/mobile-web-app/session/mobile-web-scroll-benchmark.mjs) drives the compiled mobile page in the existing mock-shell runner. It works on a bundle built before these changes. The default smoke scenarios still run without this option. The command adds no code to the phone.

Build the page once in each checkout with that checkout's dependencies installed. In each root, run

```sh
export ORCA_BACKGROUND_LAUNCH=1
(cd mobile && node scripts/build-terminal-document-script.mjs)
pnpm build:mobile-web
```

Run both pages from the checkout containing the benchmark. Point `BEFORE` to the earlier checkout. Use the same browser binary for both. The example uses a local Chromium. For the installed Playwright WebKit, use `--browser webkit` and omit `--executable-path`.

`--measure-scroll` takes a whole number of milliseconds from 0 to 5000. Use an explicit `0` for the control. Each full-screen scenario waits seven round trips and has a 60-second limit. Increase the outer timeout in this example if you try longer delays.

I ran the six Chromium scenarios once at each endpoint on the build from 8ea95bc. With no added delay, both full-screen 24-row drags first moved at 3 ms. At 5,000 ms the first changes took 5,004 ms for Claude Code and 5,003 ms for OpenCode. Both delivered 24 reports at each delay. Local scrollback moved at 1 ms in both runs and sent no wheel input.

At 5,000 ms a first Chat open took 5,186–5,202 ms. The Chromium fixture then set the list's `scrollTop` directly, bypassing touch handling. All three 288 px peeks moved through loaded rows. The first scroll events arrived 2–15 ms after the first assignment. The fixture then requested five screens over one second, updating `scrollTop` on each animation frame. The list reached the edge of loaded history and moved 2,802 of the requested 3,610 px, with 233–250 ms of blocked frames.

```sh
runner=config/scripts/mobile-web-app/session/check-mobile-web-session.mjs
for page in "$BEFORE/out/mobile-web" "$PWD/out/mobile-web"; do
  for delay in 0 320 650; do
    ORCA_BACKGROUND_LAUNCH=1 timeout 150 node "$runner" "$page" \
      --browser chromium --executable-path /usr/bin/chromium --measure-scroll "$delay"
  done
done
```

Look for `[mobile-scroll]` JSON lines. The runner opens a fresh 390 × 844 page per scenario and drives scenarios serially. For Chat, a page-side clock measures the first click to the arrival of the last numbered message in the DOM. The stream list records full terminal output and input-only leases. It delays each input open, send reply, screen update, initial chat snapshot and history read by the supplied number of milliseconds. It uses deterministic numbered screens. One input batch produces one update, regardless of how a particular CLI might paint. Only the full-screen path should send wheel reports.

- The first gesture sends three line-wheel events. The next sends 24 events at 60 Hz. A final four-event burst followed by a two-pixel reversal checks whether the phone still dispatches queued movement. The page records the dispatch time and order of each send around the correction. The fixture matches the requests by ID. `oldDirectionAfterCorrection` counts older-direction reports posted after the correction, and `lastOldDirectionMs` measures the last one from the correction. A null time means none were sent. Reports already issued can still produce redraws. A missing first change is `null`. Visible changes use DOM mutations. They exclude display composition.
- For each agent, count taps into Chat and back, requests before opening, and extra page reads and bytes during a 288 px peek. Then request five screens in one second and record actual movement and time clamped at the loaded edge. On OpenCode, scroll to row 98 in two independent sessions. Edit 160 in one and remove 144 in the other. Compare `beforeY` with `afterY` after the refresh. A missing or offscreen row indicates a lost position.
- The CLI reports observations without timing thresholds. Its pass line means the scenario completed. It can complete on a build that dropped the short swipe. Compare the measurements.

## How the paired runs were made

The [paired data](./paired.csv) covers the additional end-to-end lab runs. The engine column distinguishes Android WebView, Linux WebKit and Chromium. A blank rate means no bandwidth cap. The Android edge cases vary the page delay independently from the session round trip. Most entries are individual observations. Repeated measurements, their counts and medians are identified. Empty cells mean an event never occurred or a row was outside the visible area. These values isolate behavior on this setup. Timing varies with scheduling, fonts and the WebView version. A negative last-change time means the last visible change preceded the gesture marker.

**Terminal.** The full release page ran in Android 15 WebView 124 on a shared API 35 x86_64 emulator, 412 × 915 CSS pixels. A temporary test activity hosted it. A local WebSocket carried fixture bridge events. Real Claude Code 2.1.358 in fullscreen mode and OpenCode 1.19.6 ran offline in 52-column, 36-row Linux PTYs. Each resumed a synthetic conversation with 12 exchanges of 24 numbered results. The main timing series simulated successful ordered-input opens and replies. The input handler series exercised the production handlers as described above. A separate check exercised the production sequence ledger with ten writes, including a paste and a path change. The renderer, input queue and actual CLI process ran during the live comparisons.

**Gesture and clocks.** Prime a live PTY with one downward report. For a drag, issue 24 one-row touch moves at 60 Hz, then hold for 125 ms before lifting to suppress inertia. Measure from the first move to a change in the visible numbered rows, between successive changes, and from the last move to the final change. Terminal row markers are identifiers, so result distance can differ from the number of wheel reports. The CLI chooses how far each report moves. Short and cold-start cases use an unprimed screen fixture. To brake, lift after ten moves and touch again 80 ms later. Count sends more than 4 ms after the brake. Separately, Android injected a 400 ms swipe from (455, 360) to (455, 1320) and a stop tap about 100 ms later. Android varies the number and timing of touch events.

**Transport.** Split the added delay evenly across the two directions. The constrained tests serialized compressed output and 120-byte simulated acknowledgements in the same return queue. A 5 ms batch used the production terminal encoder and mobile compressor to calculate the byte cost. Byte totals for PTY output exclude acknowledgements, WebSocket, encryption and transport headers. The ordinary screen fixture used 200 kb/s and serialized full screen updates as plain text for its pressure control. Neither model includes packet loss, a deployed relay, remote execution through SSH or real authorization and write latency.

**Live output.** To compare different byte loads at a fixed write rate, send 50 status frames 10 ms apart while the actual CLI is scrolling. Each frame saves and restores the cursor and overwrites row 35 with a status line 24 times. Use either the same 20 characters each time or a seeded sequence of different characters. Run both at 100 ms added round trip and 250 kb/s. Measure peak downstream backlog including serialization. For the separate uncapped jitter pair, vary each one-way delay by a sine wave of amplitude 27 ms around 160 ms, with periods of 286 and 226 ms. Preserve order in both directions.

**History.** A 160-message fixture with a 40-message first window measured view switching. The timing starts at the first click, so the old menu path includes the automation delay between clicks. The cached return holds the next snapshot through a second drag. For edits and paging, the same page used production transcript handlers and watchers against seeded OpenCode SQLite or Claude Code JSONL with local paths and in-process queries. The paging fixture holds 260 messages. The short drag used touch input. The controlled-speed cases moved the list each animation frame. A blocked frame fell more than 3 px short of the requested distance. Byte counts cover uncompressed transcript frames and page result JSON.

**Local scrollback.** The terminal started with 270 lines. Five short inputs measured the first change. A separate burst sent 48 wheel steps in 24 frames. While reading, a stream appended new lines every 26 ms. Desktop WebKit and the native iOS simulator checks are distinct from the Android WebView measurements.

## Limits and next measurement

An OpenCode history read can span more than one reply. The current responses have no shared revision. I edited message 100 after the first page arrived but before the second. Without a stream event for the older row, the reader kept the previous text until the next refresh. Reopening picked up the change in both OpenCode versions. A host revision carried by each page and the live stream would let the phone reject a mixed read.

The reporter used a Poco X6 Neo 5G with HyperOS 3. We have no paired trace from that handset. On a consenting affected device, repeat the same inline terminal, full-screen terminal and Chat gestures on LAN and away. Record the actual route, versions, buffer and mouse modes, gesture and reply timings, counts, bytes and frame gaps. Omit terminal contents, coordinates, credentials and identifiers. Separate first-render and reconnect time from an already connected swipe. If loaded local rows also hitch, inspect main-thread and display timing on the device.
