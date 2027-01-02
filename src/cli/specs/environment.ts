import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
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
      'Commands that take --host also accept any name this list prints, such as --host "this machine" or --host <ssh-target-name> (except `orca host rm`, which takes only the ssh:<target-id> form). A name two hosts share is refused with the exact flag for each.',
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
    path: ['host', 'stop'],
    destructive: true,
    summary: 'Stop the Orca server on an SSH host (same as Stop… in Settings)',
    usage: 'orca host stop --environment <server> --yes [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'environment', 'yes'],
    notes: [
      'Stops the managed Orca server on that host, proving the exit before the record is released.',
      'Desktop runtime only, like `orca environment stop`: a headless `orca serve` answers `managed_server_unavailable`.',
      'A refusal (live terminals, unreachable daemon) is reported as an error, not a success.',
      'Takes the server selector `orca environment list` prints (id or name), not `ssh:<id>`.'
    ],
    examples: ['orca host stop --environment build-box --yes']
  },
  {
    path: ['host', 'forget'],
    destructive: true,
    summary: 'Forget a managed server whose host is gone (same as Forget… in Settings)',
    usage: 'orca host forget --environment <server> --yes [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'environment', 'yes'],
    notes: [
      'Does not contact the host: it drops the local registration and reports the outcome as unverifiable.',
      'Headless `orca serve` only, where `orca environment forget` refuses: a desktop runtime answers with a pointer to `orca environment forget`.',
      'An SSH target this Orca runtime created is removed with the registration; a user-created target the server merely used keeps its place.',
      'Use `host stop` when the host still answers; forgetting cannot prove the server stopped.'
    ],
    examples: ['orca host forget --environment build-box --yes']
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
