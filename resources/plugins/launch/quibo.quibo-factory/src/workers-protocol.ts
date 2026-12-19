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

export type Workers = {
  list: { groups: Record<WorkerStatus, Worker[]>; total: number; hidden: number } | null
  max: number
  error: string | null
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    workers: { input: null; output: Workers }
  }
}
