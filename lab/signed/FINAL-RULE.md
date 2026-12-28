# Rule: the final head of PR #90396

Written on 28 December 2026, before any run of it. `final` is `8979319167c`, `old` is `6e424de1b99` (helper without the fallback work), `before` is `6bedc875a29` (main). The rest of the runs on `old` (signed Macs after the first two and one in progress, and the fallback run, which had started no round) were cancelled because they no longer say what will ship. The before/after run 52384655030 stays as planned and speaks for `old`.

## 1. Broken helper, both chips

Five chats per server, no load, about 90 minutes. Servers: `before`; `final`; `final` with its package changed (helper missing, not executable, altered); `final` with an intact package and a stand-in helper (not a program, exits, kills itself, hangs, and on Intel the other chip's); `old` with a stand-in that exits, as a control. A chip needs 10 complete rounds.

Passed if, for every broken `final` server:

1. it starts, and no chat fails;
2. in every round reads succeed in its own process, and its median ownership check is not longer than on `before`; for "hangs" at most 2.5 s, whichever is larger;
3. the altered helper is never started;
4. its log names the reader in use and the reason, without a path or user name.

And for the working helper on `final`: no failed chat, median check below 0.5 s, no refused read, the helper in use.

The control must show refused or missing in-process reads. If it does not, the run cannot tell the two heads apart.

## 2. The shared reader code: main against `final`

One small program with the reader code of each, under the server's Node, a compiled Bun program, and the signed Mac app. Same answers wanted from both, and the same number of `/bin/ps` starts, for a working helper (also after its idle stop at 60 s), and for a helper that greets and then hangs, which must stay "stalled" without `/bin/ps` or the built-in reader. For a broken helper, `final` must answer at least as many reads, no slower than main plus 0.1 s. (Node on main ships no helper, so there the comparison is with its stand-ins.)

## 3. Signed build of `final`

Part A of RULE.md again on all five Macs, with the lost helper added as a condition: after it is deleted the server must start and answer five chats. The new checksum file must name the signed bytes, for both chips.
