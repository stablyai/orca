import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

export const ENVIRONMENT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['host', 'name'],
    summary: 'Show or set the name this Orca runtime reports to connected clients',
    usage: 'orca host name [--name <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name'],
    notes: [
      'With --name, updates the answering runtime over its authenticated connection. Use an empty value to return to the detected computer name.',
      'Without --name, prints the name and platform the answering runtime reports.'
    ],
    examples: ['orca host name', 'orca host name --name build-server']
  },
  {
    path: ['host', 'list'],
    summary: 'List every machine this Orca host can target, and how to name each one',
    rootHelp: { section: 'Hosts', summary: 'List targetable machines and how to name each one' },
    usage: 'orca host list [--include-wsl] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'include-wsl'],
    booleanFlags: ['include-wsl'],
    notes: [
      'Answers "what can I target and what do I pass" in one place: this machine, the SSH targets registered on it, and the Orca servers paired with it.',
      'The three kinds are reached differently. A paired Orca server is a connection, selected with --environment <name>. An SSH target is a machine the connected Orca host reaches, selected with --host ssh:<id>. Passing one where the other belongs is the most common way to get an empty or missing-host answer.',
      'Commands that take --host also accept any name this list prints, such as --host "this machine" or --host <ssh-target-name>, and a name two hosts share is refused with the exact flag for each. Three host commands differ: `orca host rm` takes only the ssh:<target-id> form; `orca host add` takes the ssh destination to save; `orca host connect` takes only SSH targets, by ssh:<target-id> or SSH target name, so it refuses "this machine" and paired servers, and a name an SSH target shares with a paired server resolves to the SSH target (a name two SSH targets share is still refused).',
      'SSH rows include the detected remote platform after that target has connected (linux, darwin, or win32); disconnected or older targets report platform unknown.',
      'SSH rows also include whether the target is currently connected and its lifecycle status when known.',
      'Use --include-wsl to contact paired desktops for their WSL hosts and selectors. This leaves stopped distros asleep.',
      'Paired servers show their last reported platform. If it is unknown, run `orca host name --environment <name>` to refresh it.',
      "SSH targets are read from this machine's own Orca runtime, so this lists that machine's targets and not another server's. Run `orca host list` on the other machine to see the targets registered there.",
      '--environment and --pairing-code are rejected rather than ignored: paired servers come from this machine\u2019s pairing store, so a routed answer would describe two machines at once.',
      'To see which of these hosts a project is set up on, run `orca project setups --environment local` for this machine and `orca project setups --environment <id>` for each paired server.'
    ],
    examples: ['orca host list', 'orca host list --json', 'orca host list --include-wsl']
  },
  {
    path: ['host', 'rm'],
    destructive: true,
    summary: 'Remove one saved SSH target from this Orca host',
    rootHelp: { section: 'Hosts', summary: 'Remove a saved SSH target' },
    usage: 'orca host rm --host ssh:<target-id> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'host'],
    notes: [
      'Removes the target the same way Settings does: its connection closes, and the passive ~/.ssh/config import does not add the alias back. Restore removed hosts in Settings brings it back.',
      'Takes only the --host ssh:<target-id> form that `orca host list` prints. This machine and paired Orca servers are refused; remove a paired server with `orca environment rm`.',
      '--environment and --pairing-code are rejected rather than ignored: SSH targets are removed from this machine\u2019s own Orca runtime.'
    ],
    examples: [
      'orca host rm --host ssh:ssh-1783599077486-fyasux',
      'orca host rm --host ssh:ssh-1783599077486-fyasux --json'
    ]
  },
  {
    path: ['host', 'add'],
    summary: 'Save an SSH target on this Orca host, optionally connecting to it',
    usage:
      'orca host add --host <host-or-ssh-config-alias> [--user <user>] [--port <port>] [--name <name>] [--connect] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'host', 'user', 'port', 'name', 'connect'],
    notes: [
      'Saves the target the same way Settings → SSH → Add Target does. Text output names the new target as ssh:<target-id>; with --json, result.added.selector holds the ready-to-use --host ssh:<target-id> flag (with or without --connect).',
      '--host is the ssh destination: a hostname, an IP address, or a Host alias from ~/.ssh/config. An alias keeps its HostName, User, Port, ProxyCommand and ProxyJump, because ssh resolves it at connect time.',
      '--user overrides the alias User. --port overrides the alias Port with any value other than 22: a saved port 22 yields to the alias Port at connect time, as in Settings, so --port 22 is the same as omitting it. --name sets the label `orca host list` prints and defaults to [user@]host[:port].',
      '--connect connects right after saving, like `orca host connect`. If connecting fails, the target stays saved.',
      'Needs the Orca desktop app running on this machine: SSH targets are managed by the desktop app, not by a headless Orca server.',
      '--environment and --pairing-code are rejected rather than ignored: SSH targets are saved in this machine’s own Orca runtime.'
    ],
    examples: [
      'orca host add --host build-box',
      'orca host add --host 203.0.113.10 --user dev --port 2222 --name build-box --connect --json'
    ]
  },
  {
    path: ['host', 'connect'],
    summary: 'Connect this Orca host to one saved SSH target',
    usage: 'orca host connect --host <ssh:target-id|name> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'host'],
    notes: [
      'Connects the same way Settings does, deploying the Orca relay to the remote machine on first connect.',
      'Takes the --host ssh:<target-id> form or an SSH target name that `orca host list` prints. Only SSH targets are matched: this machine and paired Orca servers are refused, a name shared with a paired server resolves to the SSH target, and a name two SSH targets share is refused with the id for each.',
      'Needs the Orca desktop app running on this machine: SSH targets are managed by the desktop app, not by a headless Orca server.',
      '--environment and --pairing-code are rejected rather than ignored: the SSH connection is opened by this machine’s own Orca runtime.'
    ],
    examples: [
      'orca host connect --host ssh:ssh-1783599077486-fyasux',
      'orca host connect --host build-box --json'
    ]
  },
  {
    path: ['environment', 'add'],
    summary: 'Save a remote Orca runtime environment from a pairing code',
    rootHelp: {
      section: 'Environments',
      summary: 'Save a remote Orca runtime from a pairing code'
    },
    usage: 'orca environment add --name <name> --pairing-code <code> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'pairing-code', 'name'],
    notes: [
      'A code for a server that is already saved updates that server in place, keeping its name and id, once the server answers and accepts the code. Use this to pick up a new grant such as `orca pair --grant-desktop-control`.'
    ],
    examples: ['orca environment add --name work-laptop --pairing-code orca://pair?code=...']
  },
  {
    path: ['environment', 'list'],
    summary: 'List saved Orca runtime environments',
    rootHelp: { section: 'Environments', summary: 'List saved remote Orca runtimes' },
    usage: 'orca environment list [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Answers from this machine\u2019s pairing store. --environment and --pairing-code are rejected rather than ignored, because there is no other host that could answer.'
    ]
  },
  {
    path: ['environment', 'show'],
    summary: 'Show one saved Orca runtime environment',
    rootHelp: { section: 'Environments', summary: 'Show one saved remote Orca runtime' },
    usage: 'orca environment show --environment <selector> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'environment']
  },
  {
    path: ['environment', 'rm'],
    destructive: true,
    summary: 'Remove one saved Orca runtime environment',
    rootHelp: { section: 'Environments', summary: 'Remove a saved remote Orca runtime' },
    usage: 'orca environment rm --environment <selector> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'environment']
  }
]
