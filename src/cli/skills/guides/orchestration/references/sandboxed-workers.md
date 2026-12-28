# Workers whose sandbox blocks Orca

A sandbox that denies Unix sockets denies Orca too: commands fail with `runtime_access_denied`. Do not
open the socket or turn the sandbox off: a process that reaches it and can read Orca's files can do
anything Orca can. Let one command out instead, the brief's own with `as-worker` added:

```text
ORCA orchestration as-worker <send | ask | check | reply | task-update | request-show>
```

Add it when Orca prints one of those commands, too, and drop any path before `orca`; for
`send --type question` use `as-worker ask`. No flag names a recipient, a file to read or another Orca, so
put text in `--body`, `--question` or `--note`. `--dispatch-capability` is something else: only older Orca
hosts read it.

`as-worker` sends a credential Orca put in the worker's terminal (`ORCA_DISPATCH_CAPABILITY`), never
Orca's access token. The sender comes from it. Leave the brief's `--from` and `--terminal` in: every shell in
a tmux server has the credential of the terminal that started it, and Orca refuses a command that names
another worker. It can send `status`, `escalation` and `worker_done`, ask, add progress notes, read that
worker's mail and receipts, and answer that mail. Orca refuses everything else with `forbidden`. Mail of a
Run the worker started itself is read and answered without `as-worker`.

The credential stops when the Dispatch settles, fails, is stopped or is retried: a late report gets
`dispatch_inactive` or `unauthorized` and changes nothing. Where Orca only assumed that the worker failed or
stopped, the command without `as-worker` can still report if the sandbox lets it out. A follow-up in the
same open terminal keeps the credential; a message that names no Task or Dispatch then counts for the
follow-up. A worker Orca resumes in a new terminal, as after a reboot, gets a new one, and the old one stops.

If a reply is lost, run what the error prints: with the same request ID a report counts once.

## The setting (macOS and Linux)

Only the user may add it: show it to them, and never edit these files yourself. If the brief says
`orca-ide`, add it for both names, because Orca's error hints say `orca`.

Codex, also when read-only, in `~/.codex/rules/default.rules`:

```python
host_executable(name = "orca", paths = ["/usr/local/bin/orca"])
prefix_rule(pattern = ["orca", "orchestration", "as-worker"], decision = "allow")
```

`paths` is what `command -v orca` prints in an Orca terminal. Without that line Codex also lets out a path
such as `./orca`, even to a file the worker wrote.

Claude Code 2.1.285 or later, in `~/.claude/settings.json`:

```json
{
  "sandbox": {
    "allowUnsandboxedCommands": false,
    "excludedCommands": ["orca orchestration as-worker *"]
  },
  "permissions": { "allow": ["Bash(orca orchestration as-worker *)"] }
}
```

Merge all of it into what the file has, and keep `"enabled": true` if it is there: without it the sandbox is
off. Take out older entries that let other `orca` commands out, such as `orca *`, here and in Codex's rules.

Without `allowUnsandboxedCommands: false` Claude can run a blocked command again outside the sandbox, and
with full permissions, Orca's default, nobody is asked: a plain `orca` command then goes out with Orca's
access token. The `permissions` line keeps a worker without full permissions from being asked before every
report.

Older versions let more out. Before 2.1.285 a repository's settings could undo the user's `false`, and up to
2.1.276 one listed command took every other command in the same call out with it. 2.1.323 closed more such
ways out, so newer is better.

This is a user setting: it holds for every Claude Code session whose sandbox is on, not only for workers. In
none of them can Claude run a blocked command, `orca` or any other, again outside. So:

- A worker without a credential (see Limits) cannot report at all.
- A coordinator needs settings of its own. Start it in a terminal, not as a chat, for example with
  `claude --settings '{"sandbox":{"excludedCommands":["orca *"]}}'`. That lets out plain `orca`, one command
  at a time: no path before it, no `parallel-start` script. Do not put it in Orca's default arguments for
  Claude Code: workers get them too.

Both agents run the first `orca` on `PATH`. Do not add the setting if a folder the worker can write to, such
as `./node_modules/.bin`, comes before Orca's there: a program it puts in would run outside the sandbox.

The setting lets an honest worker report without full access to Orca. It does not contain one that means
harm: Claude Code's sandbox holds only shell commands. With full permissions its file tools can still change
these settings or a program on `PATH`, and a repository's own `.claude/settings.json` can loosen the sandbox.

Run the command by itself, each text in single quotes, with `’` for an apostrophe even if the brief says
`'\''`. That, a backtick or `$` in a text, a variable assignment, `cd`, pipe, redirection or second command
can keep it in the sandbox, where it is blocked. Claude Code does not let out one of more than about 9,000
characters.

## Limits

These workers get no credential and keep the commands without `as-worker`, which the setting for Claude Code
does not let out:

- any agent but Codex and Claude Code, and every chat worker (choose **CLI** for the agent in
  Settings → Agents);
- one in a terminal Orca did not open for it: `--terminal` and a follow-up after such work, `dispatch --to`,
  a tab the user reopened;
- one that comes back in its old terminal, as after sleep or an account switch;
- one in a WSL shell of a Windows Orca, or where Orca is too old to have this command, here or on the paired
  computer that asked for the worker;
- one in Claude Code's background (`claude --bg`, `/background`): those jobs share the environment of
  whichever terminal started the first;
- all of them while **Separate server per Codex terminal** is off or `ORCA_CODEX_ISOLATE=0` is set: a
  `codex` typed in a worker's terminal would then share its environment with other tabs;
- one whose Codex `shell_environment_policy` keeps `ORCA_*` variables from commands.
