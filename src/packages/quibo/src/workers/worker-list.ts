import type { HostAdapter, HostAgent, HostAgentStatus } from '../bridge/host-contract'

export const MAX_WORKERS = 10

/** The architect is not a worker: it has its own session card. */
export const WORKER_ROLES = ['worker', 'tester', 'coordinator', 'retro'] as const
export type WorkerRole = (typeof WORKER_ROLES)[number]

/** In display order, which is also who survives the cap. */
export const WORKER_STATUSES = ['running', 'waiting', 'error', 'idle'] as const
export type WorkerStatus = (typeof WORKER_STATUSES)[number]

export type Worker = {
  paneId: string
  seatId: string
  name: string
  role: WorkerRole
  ticketId: string | null
  /** The agent CLI in the pane, such as `claude`. */
  runtime: string | null
  provider: string | null
  /** Null until a host reports it. */
  model: string | null
  status: WorkerStatus
  cwd: string | null
}

export type WorkerList = {
  groups: Record<WorkerStatus, Worker[]>
  /** Every worker on the host, including those over the cap. */
  total: number
  hidden: number
}

const STATUS_BY_HOST_STATUS: Record<HostAgentStatus, WorkerStatus> = {
  working: 'running',
  blocked: 'waiting',
  idle: 'idle',
  done: 'idle',
  unknown: 'error'
}

// Why: CLIs that serve several vendors stay unmapped rather than guessed.
const PROVIDER_BY_RUNTIME = new Map([
  ['claude', 'anthropic'],
  ['codex', 'openai'],
  ['gemini', 'google']
])

/** Reads the `<role>[-<ticket>[-<suffix>]]` seat naming convention. */
export function parseWorkerName(
  name: string
): { role: WorkerRole; ticketId: string | null } | null {
  const [head = '', ...rest] = name.toLowerCase().split('-')
  const role = WORKER_ROLES.find((candidate) => candidate === head)
  if (!role) {
    return null
  }
  const ticket = /^([a-z][a-z0-9]*-\d+|\d+)(?:-|$)/.exec(rest.join('-'))?.[1]
  return { role, ticketId: ticket?.toUpperCase() ?? null }
}

function toWorker(agent: HostAgent): Worker | null {
  const parsed = agent.name ? parseWorkerName(agent.name) : null
  if (!agent.name || !parsed) {
    return null
  }
  return {
    paneId: agent.paneId,
    seatId: agent.seatId,
    name: agent.name,
    ...parsed,
    runtime: agent.kind,
    provider: PROVIDER_BY_RUNTIME.get(agent.kind ?? '') ?? null,
    model: null,
    status: agent.alive ? STATUS_BY_HOST_STATUS[agent.status] : 'error',
    cwd: agent.cwd
  }
}

export function buildWorkerList(agents: readonly HostAgent[]): WorkerList {
  const workers = agents
    .map(toWorker)
    .filter((worker) => worker !== null)
    .sort(
      (a, b) =>
        WORKER_STATUSES.indexOf(a.status) - WORKER_STATUSES.indexOf(b.status) ||
        a.name.localeCompare(b.name)
    )
  const groups: WorkerList['groups'] = { running: [], waiting: [], error: [], idle: [] }
  for (const worker of workers.slice(0, MAX_WORKERS)) {
    groups[worker.status].push(worker)
  }
  return { groups, total: workers.length, hidden: Math.max(0, workers.length - MAX_WORKERS) }
}

export type WorkerListWatch = {
  host: Pick<HostAdapter, 'agents'>
  /** Called on the first read, then only when the list changes or after an error. */
  onChange: (list: WorkerList) => void
  onError: (error: unknown) => void
  intervalMs?: number
}

/** Polls the host until the returned function is called. */
export function watchWorkerList(watch: WorkerListWatch): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let last: string | null = null

  // Why: the next poll is scheduled after this one settles, so a slow host never stacks reads.
  async function poll(): Promise<void> {
    try {
      const list = buildWorkerList(await watch.host.agents())
      const next = JSON.stringify(list)
      if (!stopped && next !== last) {
        last = next
        watch.onChange(list)
      }
    } catch (error) {
      if (!stopped) {
        last = null
        watch.onError(error)
      }
    }
    if (!stopped) {
      timer = setTimeout(() => void poll(), watch.intervalMs ?? 2000)
    }
  }

  void poll()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
