import type { HostAdapter, HostAgent, HostAgentStatus } from '../bridge/host-contract'

export const MAX_WORKERS = 10

/** The architect is not a worker: it has its own session card. */
export const WORKER_ROLES = ['worker', 'tester', 'coordinator', 'retro'] as const
export type WorkerRole = (typeof WORKER_ROLES)[number] | 'engine'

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

// Why: the Engine's orca runner names each ticket worktree `quibo-ticket-<number>-<id prefix>`; a taken folder gets `-<n>`.
const ENGINE_WORKSPACE = /^quibo-(ticket-(\d+)-[a-z0-9]{1,8})(?:-\d+)?$/

/** The ticket of an Engine run's workspace name, as `slug` (`ticket-<n>-<id>`) and card id. */
export function parseEngineWorkspace(name: string): { slug: string; ticketId: string } | null {
  const match = ENGINE_WORKSPACE.exec(name.toLowerCase())
  return match ? { slug: match[1], ticketId: `T-${match[2]}` } : null
}

/** The slug the orca runner derives from an Engine ticket. */
export function engineTicketSlug(ticket: { id: string; number: number }): string {
  return `ticket-${ticket.number}-${ticket.id
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 8)
    .toLowerCase()}`
}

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

export type WorkerListOptions = {
  /** The list cap; defaults to `MAX_WORKERS`. */
  max?: number
  /** Slugs of the active org's Engine tickets; Engine agents of other tickets are left out. */
  engineTickets?: ReadonlySet<string>
}

function roleOf(
  name: string,
  engineTickets: ReadonlySet<string>
): { role: WorkerRole; ticketId: string | null } | null {
  const engine = parseEngineWorkspace(name)
  if (engine) {
    return engineTickets.has(engine.slug) ? { role: 'engine', ticketId: engine.ticketId } : null
  }
  return parseWorkerName(name)
}

/** Seat-named workers, plus Engine agents of the given tickets. */
export function isListedWorker(
  agent: HostAgent,
  engineTickets: ReadonlySet<string> = new Set()
): boolean {
  return Boolean(agent.name && roleOf(agent.name, engineTickets))
}

function toWorker(agent: HostAgent, engineTickets: ReadonlySet<string>): Worker | null {
  const parsed = agent.name ? roleOf(agent.name, engineTickets) : null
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

export function buildWorkerList(
  agents: readonly HostAgent[],
  options: WorkerListOptions = {}
): WorkerList {
  const max = options.max ?? MAX_WORKERS
  const engineTickets = options.engineTickets ?? new Set<string>()
  const workers = agents
    .map((agent) => toWorker(agent, engineTickets))
    .filter((worker) => worker !== null)
    .sort(
      (a, b) =>
        WORKER_STATUSES.indexOf(a.status) - WORKER_STATUSES.indexOf(b.status) ||
        a.name.localeCompare(b.name)
    )
  const groups: WorkerList['groups'] = { running: [], waiting: [], error: [], idle: [] }
  for (const worker of workers.slice(0, max)) {
    groups[worker.status].push(worker)
  }
  return { groups, total: workers.length, hidden: Math.max(0, workers.length - max) }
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
