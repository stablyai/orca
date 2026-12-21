export type WorkerStatus = 'running' | 'waiting' | 'error' | 'idle'

export type Worker = {
  paneId: string
  name: string
  role: string
  ticketId: string | null
  runtime: string | null
  provider: string | null
  model: string | null
  status: WorkerStatus
}

export type ContextRow = {
  text: string
  tone: 'neutral' | 'warning' | 'danger'
  level: 'ok' | 'warn' | 'alert' | null
  target: { paneId: string; name: string; session: string | null }
  /** Why Compact is unavailable right now. */
  blocked: string | null
}

export type Architect = {
  paneId: string | null
  agent: { name: string; status: string } | null
  queued: number | null
  lastWakeAt: number | null
  error: string | null
}

export type IdleTarget = ContextRow['target']
export type IdleWorker = { target: IdleTarget; idleMs: number }
export type StaleSession = {
  target: ContextRow['target'] & { ticketId: string; closedAt: number }
  status: string
  cwd: string | null
}
export type CloseResult = {
  closed: string[]
  skipped: { name: string; reason: string }[]
  error: string | null
}

export type WorkerAction = 'pause' | 'resume' | 'stop'
export type ActionRequest = { action: WorkerAction; target: IdleTarget }
export type AuditEntry = {
  at: number
  action: WorkerAction
  name: string
  paneId: string
  error: string | null
}

/** An engine machine's dispatcher cap wins over the org's `maxConcurrent` setting. */
export type CapSource = { kind: 'engine'; machine: string } | { kind: 'org' } | { kind: 'default' }

export type Workers = {
  /** Action targets by pane id. */
  targets: Record<string, IdleTarget>
  /** Sessions whose ticket closed over 24 hours ago. */
  stale: StaleSession[]
  paused: string[]
  /** Newest first. */
  audit: AuditEntry[]
  list: {
    groups: Record<WorkerStatus, Worker[]>
    total: number
    /** Working agents: what the cap counts. */
    working: number
    /** Idle or done agents, outside the cap. */
    idle: number
    hidden: number
    /** Workers whose organisation cannot be told; in no other count. */
    unassigned: Worker[]
  } | null
  /** The cap working agents count against; `capSource` says where it came from. */
  max: number
  capSource: CapSource
  architect: Architect | null
  context: Record<string, ContextRow>
  /** Workers idle past the threshold, including any over the list cap. */
  idle: IdleWorker[]
  error: string | null
}

export type FocusAgentResult = { error: string | null }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    workers: { input: null; output: Workers }
    compact: { input: ContextRow['target']; output: { error: string | null } }
    closeIdle: { input: IdleTarget[]; output: CloseResult }
    closeStale: { input: StaleSession['target'][]; output: CloseResult }
    workerAction: { input: ActionRequest; output: { error: string | null } }
    focusArchitect: { input: null; output: { error: string | null } }
    focusAgent: { input: { name: string }; output: FocusAgentResult }
    openChat: { input: { name: string }; output: { error: string | null } }
  }
}
