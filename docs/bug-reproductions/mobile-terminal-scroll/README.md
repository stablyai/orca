# Mobile scrolling over a long connection

[Issue #86677](https://github.com/stablyai/orca/issues/86677) · [Original investigation](./investigation.md) · [Before and after data](./paired.csv) · [Interactive timeline](./traces.html)

**The CLI decides what to show in a full-screen terminal.** Each swipe sends wheel input to the computer, which scrolls and draws a new screen. The old sender could use all eight outstanding slots in the first half of a drag. It waited for replies, then sent up to twelve reports together. On the first swipe, opening ordered input could take longer than the 250 ms lifetime of a wheel report. Three short moves could disappear entirely.

An ordinary terminal already has its scrollback. Chat already has the loaded part of the transcript. Both can move locally. For Claude Code and OpenCode sessions with a readable transcript, use the **Chat** button to read history and **Terminal** to return to the interactive CLI. This keeps the existing default view and avoids transcript requests just for opening a terminal.

The [original measurements](./investigation.md#what-can-be-attributed-to-relay) reproduced the stall with a delayed direct connection and with a local Relay forwarder at equal delay. A deployed relay can still add distance or congestion. We did not measure a production session or the reporter's handset.

## What changed on the phone

Each link includes a comparison against its own parent. The measurements below compare [the original mobile page at 1c49956](https://github.com/stablyai/orca/tree/1c499562cd9b0f1654f6252a00d554eec5582e31) with [all seven changes at fe57967](https://github.com/stablyai/orca/tree/fe57967da9f21c2bef33755077c083b8cb4f54d4). Both use the same host and bridge behavior.

| Change                                                                               | Effect                                                                                                                                   | Trade-off                                                                                               |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [1. Pace wheel input](https://github.com/stablyai/orca/pull/87865)                   | Prepare ordered input on the visible terminal. Spread batches over measured reply time. Cancel queued movement when the user brakes.     | One earlier open on capable hosts. Smoother CLI redraws can cost more bytes.                            |
| [2. Put Chat in the header](https://github.com/stablyai/orca/pull/87889)             | One tap in either direction. Chat uses local rows and keeps an input-only terminal lease.                                                | The first transcript still needs a snapshot. Chat represents messages and omits some full-screen state. |
| [3. Keep OpenCode pages](https://github.com/stablyai/orca/pull/87912)                | Retain verified overlap and check older rows after replacements, including replies shortened by the byte limit.                          | Checking deep history can be expensive. Older edits can be stale during the check.                      |
| [4. Pace older reads](https://github.com/stablyai/orca/pull/87948)                   | Account for rows already loaded. Request about a second of travel ahead, bounded to 1½–10 screens.                                       | A fast fling can outrun the first page.                                                                 |
| [5. Start local scrolling sooner](https://github.com/stablyai/orca/pull/87966)       | Let xterm see the first row before its next paint. Accumulate the remaining steps and correct rounding at whole rows.                    | Slightly more synchronous work on the first input.                                                      |
| [6. Preserve position through deletion](https://github.com/stablyai/orca/pull/88010) | Recognize a matching ordered subset of the OpenCode tail. Verify the older prefix.                                                       | Ambiguous replacements still reset the window.                                                          |
| [7. Group OpenCode redraws](https://github.com/stablyai/orca/pull/88051)             | Use a 54 ms target for confirmed OpenCode sessions. Keep the 32 ms target for Claude Code, whose acceleration depends on report spacing. | Coarser motion on some links.                                                                           |

### Bundle size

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

An OpenCode replacement can verify only the part that overlaps the newest messages. A deleted older row can remain visible until verification finishes. Mobile schedules a check on reopen or after 1.5 seconds of quiet, with a scheduling limit of five seconds during continuous updates. Only one read chain runs at a time, with a 15-second budget. An invalid or rejected page drops the unverified prefix. The user can page back again. In Chromium, delaying the read for 1.75 seconds across a reset, a view switch or an append preserved the newer state.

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

## Repeat the browser benchmark

The [opt-in command](../../../config/scripts/mobile-web-app/session/mobile-web-scroll-benchmark.mjs) drives the compiled mobile page in the existing mock-shell runner. It works on a bundle built before these changes. The default smoke scenarios still run without this option. The command adds no code to the phone.

Build the page once in each checkout with that checkout's dependencies installed. In each root, run

```sh
export ORCA_BACKGROUND_LAUNCH=1
(cd mobile && node scripts/build-terminal-document-script.mjs)
pnpm build:mobile-web
```

Run both pages from the checkout containing the benchmark. Point `BEFORE` to the earlier checkout. Use the same browser binary for both. The example uses a local Chromium. For the installed Playwright WebKit, use `--browser webkit` and omit `--executable-path`.

```sh
runner=config/scripts/mobile-web-app/session/check-mobile-web-session.mjs
for page in "$BEFORE/out/mobile-web" "$PWD/out/mobile-web"; do
  for delay in 0 320; do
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

The reporter used a Poco X6 Neo 5G with HyperOS 3. We have no paired trace from that handset. On a consenting affected device, repeat the same inline terminal, full-screen terminal and Chat gestures on LAN and away. Record the actual route, versions, buffer and mouse modes, gesture and reply timings, counts, bytes and frame gaps. Omit terminal contents, coordinates, credentials and identifiers. Separate first-render and reconnect time from an already connected swipe. If loaded local rows also hitch, inspect main-thread and display timing on the device.
