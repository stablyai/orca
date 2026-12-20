# Verify Claude edits in one trusted worktree

Orca can ask Claude Code to check edits before ending a native chat turn.
The [Throng 0.6.0 hook](https://github.com/Mattbusel/throng/blob/v0.6.0/editors/claude-code/hooks/throng-stop.mjs)
records the Git tree at prompt submission. When the tree changes, the stop
hook runs `throng check` and returns failing check output to Claude. Missing
tools, missing checks and timeouts can allow a stop without verification.
A green check only covers the commands the repository defines.

**Only enable this on trusted code.** Checks run repository commands and
can access the network. A failure can send output to your Claude provider
and use additional tokens for up to three blocked stops per session by
default. Keep secrets out of test output. Do not also enable the full
Throng plugin. This setup loads only its two hooks.

1. Install [the free CLI](https://github.com/Mattbusel/throng/releases/tag/v0.6.0)
   on the host PATH, Node 18+ and Claude Code with exec-form hook support.
   Save the linked hook outside the worktree in a trusted directory.
2. Run `throng check --repo /absolute/path/to/worktree` to inspect the checks.
3. Set these environment variables on the Orca host before starting Orca.
   Use absolute paths for all three, including on Windows.

   | Variable               | Path                                |
   | ---------------------- | ----------------------------------- |
   | `ORCA_THRONG_WORKTREE` | Exact Git worktree launch directory |
   | `ORCA_THRONG_NODE`     | Node executable                     |
   | `ORCA_THRONG_HOOK`     | Saved `throng-stop.mjs`             |

4. Start a new writable native Claude chat there. A failing check after an
   edit should return the failure to Claude. An existing agent can reconnect
   to finish pending work. Before starting a new agent, remove any `--settings`
   flag from Command or Arguments, or disable verification for this worktree.

Unset `ORCA_THRONG_WORKTREE` and restart with a fresh chat to disable the
hooks. When an existing chat reconnects, Orca replaces a kept agent whose
hooks changed after it finishes pending work. No project or account settings are written. Read-only sessions,
other directories and terminal launches are unchanged.

[Free setup help](https://throng.tensorust.com/start?source=integration)
is available. If a failed check needs shared team follow-up,
[Cloud recovery](https://throng.tensorust.com/account?source=integration&intent=recovery&plan=pro&interval=month)
is a separate paid service. The integration does not call it or sign you up.
