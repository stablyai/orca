# Ctrl+C on a terminal whose input is full: result, and a fix that was not built

Decision: not built. Every terminal has this limit, it has nothing to do with Bun, and discarding a user's input has its own risk.

## Numbers

Runs 52203180377 (node-pty alone), 52203464849 first part (through the servers), 52206781611 (`bare.py`), and the workflow "scratch ctrlc after" (`after.py`, macOS; the Linux try was local).

| node-pty alone, stopped / ignored       | macOS 15 | Ubuntu 24.04 |
| --------------------------------------- | -------- | ------------ |
| flood only                              | 200 / 0  | 200 / 0      |
| 8 KB without Enter                      | 50 / 0   | 50 / 0       |
| input full                              | 0 / 50   | 0 / 50       |
| 8 KB of lines pasted                    | 0 / 50   | 0 / 50       |
| input full, a Python program reads late | 190 / 10 | 199 / 1      |

- macOS refuses the byte (EAGAIN), also for a direct write past node-pty. Ubuntu refused 31 of 50 (full), and took the others and all 50 (pasted) without effect.
- Enough: 1,022 unread bytes on macOS, 4,095 on Linux; one byte less works 10 of 10. In line mode only finished lines count.
- The same on a bare pty with no terminal software, and in all four server/daemon pairings: 7 presses per case and pairing on macOS, 8 on Linux (30 were planned).
- The 11 presses lost by the late reader come from the Python test program: on a bare pty on macOS it lost 8 of 300, a C program 0 of 300.
  `node-pty.mjs` files these as errors ("kill ESRCH"); by the rule they are ignored presses.
- Not the cause of the original event: about 24 bytes were typed before that press and little over 100 by the retries. That cause is unknown.

## Proposal

In the node-pty patch (Unix part) and in the Rust host: when a write is exactly one 0x03 byte and the input is full, drop our own queued input
from before it, discard the terminal's unread input (`tcflush(TCIFLUSH)` on the terminal side), then write the 0x03 as usual.

- On a bare pty this stopped the program 40 of 40 times on each system.
- Never signal the program without discarding: on Linux 142 of the pasted lines then ran as shell commands (one try; none in one try on macOS).
- `bare.py` reports TIOCSIG as failing on macOS. That is the script: it passes a packed value where macOS wants the number. `after.py` does it right.

Must not fire when: ISIG is off (raw programs, nested ssh, tmux), the interrupt character is not 0x03, NOFLSH is set, 0x03 is part of a paste or of a
longer write, there is no foreground group, or the input is not full. Windows stays as it is.

To prove first: how to tell "full" on Linux, where the byte is often taken, and each row of "must not fire" on both systems.
Running daemons would get it only when they are replaced.

## Ten old-round jobs, judged once on 28 December after all had ended (runs 52203464849 and 52216878161)

All ten jobs ended normally, with a start and an end line in every file and no error or failed round. Build `f5a9a96daee` (main `3b3a0382dbf`), macOS 15 on Apple chips.
Presses with a live flood in the foreground, ignored presses:

| Server/daemon                          | Old round | Ignored | First press after typing | Ignored | Bound (95%) |
| -------------------------------------- | --------- | ------- | ------------------------ | ------- | ----------- |
| Node/Node                              | 46,260    | 0       | 257                      | 0       | 1 in 15,420 |
| Bun/Node, the pairing of the old event | 46,260    | 0       | 257                      | 0       | 1 in 15,420 |
| Node/Bun                               | 23,580    | 0       | 131                      | 0       | 1 in 7,860  |
| Bun/Bun                                | 22,680    | 0       | 126                      | 0       | 1 in 7,560  |

The target was 27,000 for Bun/Node and Node/Node. By the rule: no event, so only a bound, and the cause of the old event stays unknown.
A true rate of 1 in 9,055 would give no event here with a chance of 0.6%; 1 in 40,000 still 31%. v1.4.324, Intel, macOS 26/27 and Linux had no old rounds.
