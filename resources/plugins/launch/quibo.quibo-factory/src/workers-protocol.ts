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
export type CloseResult = {
  closed: string[]
  skipped: { name: string; reason: string }[]
  error: string | null
}

export type Workers = {
  list: { groups: Record<WorkerStatus, Worker[]>; total: number; hidden: number } | null
  max: number
  architect: Architect | null
  context: Record<string, ContextRow>
  /** Workers idle past the threshold, including any over the list cap. */
  idle: IdleWorker[]
  error: string | null
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    workers: { input: null; output: Workers }
    compact: { input: ContextRow['target']; output: { error: string | null } }
    closeIdle: { input: IdleTarget[]; output: CloseResult }
    focusArchitect: { input: null; output: { error: string | null } }
  }
}
