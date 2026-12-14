import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const ORCHESTRATION_HOST_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'fleet', 'on'],
    summary: 'Turn the worker fleet on for the Orca host',
    usage: 'orca orchestration fleet on [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The same switch as Settings > Experimental > Worker fleet, for a host with no window such as `orca serve`.'
    ],
    examples: ['orca orchestration fleet on', 'orca orchestration fleet on --environment build-box']
  },
  {
    path: ['orchestration', 'fleet', 'off'],
    summary: 'Turn the worker fleet off for the Orca host',
    usage: 'orca orchestration fleet off [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['ORCA_WORKER_FLEET=1 in the environment of `orca serve` keeps it on regardless.'],
    examples: ['orca orchestration fleet off']
  },
  {
    path: ['orchestration', 'fleet-page', 'on'],
    summary: 'Turn the Fleet page on for the Orca host and the phones paired with it',
    usage: 'orca orchestration fleet-page on [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['The same switch as Settings > Experimental > Fleet dashboard.'],
    examples: ['orca orchestration fleet-page on']
  },
  {
    path: ['orchestration', 'fleet-page', 'off'],
    summary: 'Turn the Fleet page off for the Orca host',
    usage: 'orca orchestration fleet-page off [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca orchestration fleet-page off']
  },
  {
    path: ['orchestration', 'fleet', 'computer-use', 'on'],
    summary: 'Offer computer use on this host to work its coordinator places here',
    usage: 'orca orchestration fleet computer-use on [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Lets agents the coordinator starts here drive this desktop, so a person turns it on in the Orca app on this host (Settings > Experimental > Worker fleet); from the CLI or an agent it is refused. The host then reports computer use as ready (macOS, Accessibility and Screen Recording granted, session unlocked) or unavailable with the reason.'
    ],
    examples: ['orca orchestration fleet computer-use on']
  },
  {
    path: ['orchestration', 'fleet', 'computer-use', 'off'],
    summary: 'Stop offering computer use on this host to its coordinator',
    usage: 'orca orchestration fleet computer-use off [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Anyone may turn it off; work already running keeps what it has.'],
    examples: ['orca orchestration fleet computer-use off']
  },
  {
    // --host names the fleet host here, not the CLI route: list such commands in hostFlagNamesFleetHost.
    path: ['orchestration', 'host-role'],
    summary: 'Make a paired host a fleet worker, or stop it being one (it stays a remote host)',
    usage: 'orca orchestration host-role --host <name> --worker <on|off> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'host', 'worker'],
    notes: [
      'With the worker fleet on, pairing makes a server a remote host only: you browse it and open its projects, terminals and chats, but placement starts no workers there. A server becomes a fleet worker by joining with a worker join link, or when a person uses it as one (Use as fleet worker in Fleet, or this command from the Orca app or a paired phone); from the CLI or an agent `--worker on` is refused.',
      '`--worker off` may come from anyone: new work stops at once, its workers move away at their next turn end (or finish), and the host is a remote host only once nothing runs there. Joined workers leave with `orca leave` on them or Remove in Fleet; pool members follow their pool.',
      'A re-pair under another key drops the role, as it drops trust. With the worker fleet off every paired server takes `--on` work as before.'
    ],
    examples: ['orca orchestration host-role --host build-box --worker off']
  },
  {
    // --host names the fleet host here, not the CLI route: list such commands in hostFlagNamesFleetHost.
    path: ['orchestration', 'host-remove'],
    summary: 'Remove a fleet host that is gone (a joined worker, a pool pod or a paired server)',
    usage: 'orca orchestration host-remove --host <name|id> [--force] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'host', 'force'],
    booleanFlags: ['force'],
    notes: [
      'For a host that stays away, lost or left: it leaves host-list, Fleet, Workers and the Runs on choices, and its pairing goes. Its work stays in Fleet history under its name.',
      'A joined worker removed this way cannot resume or join again; a new install joins with a new link. A pod of an on-demand pool loses its pairing and credential; its pool admits a new pod as a new host.',
      'Refused for this coordinator, for a host whose lease is live, and for a host still running workers. In the Orca app or on a paired phone you may remove it with its workers: they are stopped here first (they show as stopped in Fleet history; one still running there is cut off). From the CLI --force is refused, and only a lost or left host (or one never seen) may be removed: an away one may be a laptop asleep.',
      'Refused for agent sessions and paired Orcas.'
    ],
    examples: [
      'orca orchestration host-remove --host pool-a-7f3c',
      'orca orchestration host-remove --host old-laptop'
    ]
  },
  {
    path: ['orchestration', 'host-list'],
    summary: 'List the hosts work can be placed on, with their settings, lease and load',
    usage: 'orca orchestration host-list [--refresh] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'refresh'],
    booleanFlags: ['refresh'],
    notes: [
      'Every paired server plus this Orca itself (`local`), with its role (fleet worker, leaving, or remote host only) and computer use while the worker fleet is on. Settings are yours; facts (os, Orca version, agent CLIs) are what each host last said about itself; the lease state is read live from liveness.',
      '--refresh asks every host whose lease is live (or unknown) about itself now.'
    ],
    examples: ['orca orchestration host-list', 'orca orchestration host-list --refresh --json']
  },
  {
    // --host names the fleet host here, not the CLI route: list such commands in hostFlagNamesFleetHost.
    path: ['orchestration', 'host-set'],
    summary: 'Set a host’s class, accepted work, trust, labels or worker cap',
    usage:
      'orca orchestration host-set --host <name|local> [--class <coordinator|server|laptop|ephemeral>] [--accepts <light,heavy>] [--trust <owner|restricted|none>] [--label <key=value>]... [--unlabel <key,...>] [--max-workers <n|none>] [--worker-ram <size|null>] [--worker-cpu <n|null>] [--ram-reserve <size|null>] [--disk-floor <size|null>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'host',
      'class',
      'accepts',
      'trust',
      'label',
      'unlabel',
      'max-workers',
      'worker-ram',
      'worker-cpu',
      'ram-reserve',
      'disk-floor'
    ],
    repeatableFlags: ['label'],
    notes: [
      'Only the fields given change. A new host starts as class=server, accepts=light,heavy, trust=none; this Orca (`local`) as class=coordinator, accepts=light.',
      '--worker-ram (e.g. 6g) and --worker-cpu cap what workers may use on the host, by the sum of their declared needs, for hosts that also run your own chats; each start still needs that much of the host’s live free RAM, and the tighter limit wins. Unset (null) means no budget: live free RAM less the reserve. --max-workers caps how many run at once; with none (the default) only room limits a host. All of them hold for --on <host> as well as selectors and --spread.',
      '--ram-reserve is the RAM always kept free for the host itself (default max(1.5 GiB, 10% of its RAM)); --disk-floor the disk always kept free on its worktree volume (default 4 GiB). Sizes take 6g, 1536m or plain MiB; null restores the default. host-list shows each with what this Orca’s work holds there.',
      'Raising trust is done by a person in the Orca app or on a paired phone; the CLI and agents can only lower it. A host that later reports another installation drops to trust=none.',
      '`worker-start --on` takes a host name, `local`, `any`, or key=value terms joined by commas: pool=<p>, os=<linux|darwin|win32>, class=<c>, label=<k>=<v>.'
    ],
    examples: [
      'orca orchestration host-set --host build-box --label pool=home --class server --max-workers 3',
      'orca orchestration host-set --host home-server --worker-ram 6g --max-workers 3',
      'orca orchestration worker-start --on pool=home --spec "run the tests" --agent claude'
    ]
  },
  {
    path: ['orchestration', 'project-limit'],
    summary: 'Cap how many workers one project runs at once, on every host and pool',
    usage: 'orca orchestration project-limit --repo <selector> --max-workers <n|null> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'max-workers'],
    notes: [
      'A project is the repository a start names with --repo (compared without case, a trailing slash or .git). A start that would exceed the limit is refused with "project max: N of M workers ... running or starting", or waits with --queue-ms; --spread plans count it too. null removes the limit. Starts naming a repository linked with host-repo-link count under that link’s checkout here, however they spell it. From the CLI or an agent a limit can only be lowered (or set where none was); raising or removing it is done by a person in the Orca app or on a paired phone, as raising trust is. The same holds for host-set’s worker budget and reserves.'
    ],
    examples: ['orca orchestration project-limit --repo app --max-workers 4']
  },
  {
    path: ['orchestration', 'project-limits'],
    summary: 'List project worker limits with the workers each counts now',
    usage: 'orca orchestration project-limits [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['orchestration', 'host-repo-link'],
    summary:
      'Link a host’s repository to this Orca’s checkout of it, for git through the credential gateway',
    usage:
      'orca orchestration host-repo-link --host <name> --host-repo <selector on the host> (--repo <repo here> | --remove) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'host', 'host-repo', 'repo', 'remove'],
    booleanFlags: ['remove'],
    notes: [
      'Work started on the host with --repo <selector> gets git through the coordinator only from the linked checkout here: fetch from its remotes (and submodules), push only to its push remote. Without a link that work has no git through the credential gateway.',
      '--host-repo is compared without case, a trailing slash or .git; --repo is this Orca’s repository by ID, path or exact name.',
      'Adding a link is done by a person in the Orca app or on a paired phone (the CLI may only --remove), like raising trust.'
    ],
    examples: ['orca orchestration host-repo-link --host build-box --host-repo app --repo app']
  },
  {
    path: ['orchestration', 'host-repo-links'],
    summary: 'List host repo links',
    usage: 'orca orchestration host-repo-links [--host <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'host']
  }
]
