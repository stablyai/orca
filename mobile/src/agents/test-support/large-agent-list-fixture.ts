import type { AgentListStatus } from '../../../../src/shared/agent-status/presentation/agent-list-status'
import type { HomeAgentEntry } from '../../worktree/catalog/home-worktree-info'
import type { AgentListInput } from '../agent-list-rows'

// Invented data at the owner's scale: three connected computers, 3,070 agents. `mac` holds 4,000
// workspaces, one of them (`orchard-monorepo`) with 940 agents behind one coordinator and its 300 workers.
export const LARGE_LIST_NOW = 1_800_000_000_000
export const BIG_WORKSPACE = 'orchard-monorepo'
export const COORDINATOR = 'mac-0'

type Plan = readonly (readonly [AgentListStatus, number])[]

const ORCHARD: Plan = [
  ['waiting', 1],
  ['failed', 2],
  ['working', 20],
  ['done', 117],
  ['idle', 800]
]
const MAC_ELSEWHERE: Plan = [
  ['waiting', 20],
  ['permission', 9],
  ['failed', 10],
  ['unconfirmed', 8],
  ['working', 100],
  ['monitoring', 30],
  ['interrupted', 60],
  ['unverifiable', 140],
  ['done', 383],
  ['idle', 1250]
]
const AIR: Plan = [
  ['blocked', 4],
  ['failed', 2],
  ['working', 10],
  ['done', 14],
  ['idle', 10]
]
const SERVER: Plan = [
  ['waiting', 2],
  ['unconfirmed', 3],
  ['working', 25],
  ['done', 30],
  ['idle', 20]
]

const statuses = (plan: Plan): AgentListStatus[] =>
  plan.flatMap(([status, count]) => Array<AgentListStatus>(count).fill(status))

function entry(
  paneKey: string,
  status: AgentListStatus,
  workspace: string,
  sortAt: number,
  childOf?: string
): HomeAgentEntry {
  return {
    worktreeId: workspace,
    workspaceName: workspace,
    repo: workspace,
    branch: 'main',
    agent: {
      paneKey,
      parentPaneKey: childOf ?? null,
      state: 'done',
      agentType: 'claude',
      prompt: paneKey,
      taskTitle: null,
      displayName: null,
      lastAssistantMessage: null,
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: sortAt,
      updatedAt: sortAt,
      activity: {
        listed: true,
        status,
        unread: false,
        clearable: status === 'done',
        sortAt,
        title: paneKey,
        ...(childOf ? { childOf } : {})
      }
    }
  }
}

// Each computer's k-th agent is a step older than every computer's (k-1)-th, so computers interleave in
// time; the big workspace's agents come first on `mac`, so it holds the newest activity there.
function hostEntries(
  host: string,
  hostIndex: number,
  plan: Plan,
  workspaceOf: (k: number) => string
) {
  return statuses(plan).map((status, k) => {
    const sortAt = LARGE_LIST_NOW - (k * 3 + hostIndex + 1) * 1_000
    // The orchard's last 300 idle agents are the coordinator's workers.
    const worker = host === 'mac' && k >= 640 && k < 940
    return entry(`${host}-${k}`, status, workspaceOf(k), sortAt, worker ? COORDINATOR : undefined)
  })
}

export function largeAgentListInput(): AgentListInput {
  const orchardSize = statuses(ORCHARD).length
  const mac = hostEntries('mac', 0, [...ORCHARD, ...MAC_ELSEWHERE], (k) =>
    k < orchardSize ? BIG_WORKSPACE : `mac-ws-${String((k - orchardSize) % 3999).padStart(4, '0')}`
  )
  const air = hostEntries('air', 1, AIR, (k) => `air-ws-${k % 10}`)
  const server = hostEntries('server', 2, SERVER, (k) => `server-ws-${k % 20}`)
  const info = (hostId: string, agents: HomeAgentEntry[]) => ({
    hostId,
    totalWorktrees: hostId === 'mac' ? 4_000 : 20,
    activeCount: 0,
    agents
  })
  return {
    hosts: [{ id: 'mac' }, { id: 'air' }, { id: 'server' }],
    hostStates: { mac: 'connected', air: 'connected', server: 'connected' },
    worktreeInfo: { mac: info('mac', mac), air: info('air', air), server: info('server', server) },
    now: LARGE_LIST_NOW
  }
}
