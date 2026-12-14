import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const ORCHESTRATION_POOL_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'pool-set'],
    summary: 'Declare or change an elastic pool of hosts made by an environment recipe',
    usage:
      'orca orchestration pool-set --pool <name> [--repo <path> --recipe <id>] [--max-members <n>] [--member-workers <n|none>] [--idle-suspend-min <n>] [--accepts <light,heavy>] [--trust <owner|restricted|none>] [--label <key=value>]... [--size <light|heavy>=<recipe>,cpu=<n>,memory=<size>[,ephemeral=<size>]]... [--budget <cpu=..,memory=..,ephemeral=..,pods=..|none>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'pool',
      'repo',
      'recipe',
      'max-members',
      'member-workers',
      'idle-suspend-min',
      'accepts',
      'trust',
      'label',
      'size',
      'budget'
    ],
    repeatableFlags: ['label', 'size'],
    notes: [
      'The recipe is an `environmentRecipes` entry in --repo/orca.yaml whose create and resume print an orca-server pairing code; create is keyed by ORCA_VM_INSTANCE_ID, and an exit status of 75 means "no capacity now".',
      'pool-set and pool-remove are yours to run outside an agent session: the recipe is read and pinned when you declare the pool, and a changed recipe is not run until you declare it again.',
      'Members join the host registry as class=ephemeral with the pool’s labels plus pool=<name> and the pool’s --trust (none by default; giving members trust is done by a person in the Orca app or on a paired phone). `worker-start --on pool=<name>` (or job-start) places on a live member with room; when none fits, the pool wakes a suspended member or creates one up to --max-members, else refuses with the reason.',
      '--size declares a member size per work weight, each made by its own recipe in the same orca.yaml (e.g. one per Kubernetes SandboxTemplate) with what one member asks for; light work takes the smallest size whose memory holds its needs, heavy work the heavy size. `--size heavy=none` removes one.',
      'A pool grows only within a limit: its recipe’s optional `capacity` step (printing {"hard": ..., "used": ...} in Kubernetes quantities, e.g. `kubectl get resourcequota -o json | jq ...`) and/or --budget (cpu, memory, ephemeral, pods for all running members together). With both the tighter wins; with neither the pool does not grow. pool-list shows the sizes, the budget in use and the quota left, and a refusal names the limit that blocked.',
      '--member-workers limits the workers one member takes at once (1 to 64); none, the default, leaves only its room to decide (RAM after its requests, CPU, disk). An edit applies to running members.',
      'A member with no work for --idle-suspend-min minutes (15 by default; 0 keeps them running) is suspended; it keeps its disk and wakes on the next start. Only the fields given change.'
    ],
    examples: [
      'orca orchestration pool-set --pool k8s --repo /srv/src/infra --recipe k8s-sandbox --max-members 4 --member-workers 2',
      'orca orchestration pool-set --pool k8s --size light=k8s-sandbox-light,cpu=500m,memory=1536m,ephemeral=2g --size heavy=k8s-sandbox-heavy,cpu=2,memory=8g,ephemeral=10g --budget memory=24g,pods=6',
      'orca orchestration worker-start --on pool=k8s --spec "run the e2e suite" --agent claude'
    ]
  },
  {
    path: ['orchestration', 'pool-list'],
    summary: 'Show pools and their members: state, server and idle time',
    usage: 'orca orchestration pool-list [--pool <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'pool']
  },
  {
    path: ['orchestration', 'pool-remove'],
    destructive: true,
    summary: 'Remove a pool, destroying its members when asked',
    usage: 'orca orchestration pool-remove --pool <name> [--destroy-members] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'pool', 'destroy-members'],
    booleanFlags: ['destroy-members'],
    notes: [
      'A pool with members is refused unless --destroy-members: each member is destroyed by its recipe (its disk too) and unpaired.'
    ]
  }
]
