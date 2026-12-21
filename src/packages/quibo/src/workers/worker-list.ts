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
  /** Every listed worker, including those not shown. */
  total: number
  /** Workers whose agent is working: what the cap counts. */
  working: number
  /** Idle or done workers, counted apart from the cap. */
  idle: number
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
  /** The cap: idle workers past it are not shown; working ones always are. Defaults to `MAX_WORKERS`. */
  max?: number
  /** Slugs of the active org's Engine tickets; Engine agents of other tickets are left out. */
  engineTickets?: ReadonlySet<string>
  /** The active org's project folders; when given, seat-named workers outside them are left out. */
  projectFolders?: readonly string[]
}

type ListScope = Pick<WorkerListOptions, 'engineTickets' | 'projectFolders'>

// Why: hosts may be Windows or remote, so paths compare by text with either separator.
function normalizePath(path: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-z]:\//i.test(slashed) ? slashed.toLowerCase() : slashed
}

function insideFolders(cwd: string | null, folders: readonly string[]): boolean {
  if (!cwd) {
    return false
  }
  const path = normalizePath(cwd)
  return folders.some((folder) => {
    const root = normalizePath(folder)
    return root !== '' && (path === root || path.startsWith(`${root}/`))
  })
}

function roleOf(
  agent: HostAgent,
  scope: ListScope
): { role: WorkerRole; ticketId: string | null } | null {
  if (!agent.name) {
    return null
  }
  const engine = parseEngineWorkspace(agent.name)
  if (engine) {
    return scope.engineTickets?.has(engine.slug)
      ? { role: 'engine', ticketId: engine.ticketId }
      : null
  }
  const folders = scope.projectFolders ?? []
  if (folders.length > 0 && !insideFolders(agent.cwd, folders)) {
    return null
  }
  return parseWorkerName(agent.name)
}

/** Seat-named workers in the org's folders, plus Engine agents of the given tickets. */
export function isListedWorker(agent: HostAgent, scope: ListScope = {}): boolean {
  return roleOf(agent, scope) !== null
}

function toWorker(agent: HostAgent, scope: ListScope): Worker | null {
  const parsed = roleOf(agent, scope)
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
  const workers = agents
    .map((agent) => toWorker(agent, options))
    .filter((worker) => worker !== null)
    .sort(
      (a, b) =>
        WORKER_STATUSES.indexOf(a.status) - WORKER_STATUSES.indexOf(b.status) ||
        a.name.localeCompare(b.name)
    )
  const working = workers.filter((worker) => worker.status === 'running').length
  // Why: an over-cap state must show which agents are working, so only idle ones are hidden.
  const shown = Math.max(max, working)
  const groups: WorkerList['groups'] = { running: [], waiting: [], error: [], idle: [] }
  for (const worker of workers.slice(0, shown)) {
    groups[worker.status].push(worker)
  }
  return {
    groups,
    total: workers.length,
    working,
    idle: workers.filter((worker) => worker.status === 'idle').length,
    hidden: Math.max(0, workers.length - shown)
  }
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
