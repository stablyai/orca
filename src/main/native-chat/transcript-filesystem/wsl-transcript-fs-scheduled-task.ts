export type WslTranscriptFsTaskPriority = 'exact' | 'scan'

export type TaskWaiter<T> = {
  resolve: (value: T) => void
  reject: (error: unknown) => void
  signal?: AbortSignal
  onAbort?: () => void
  timeout?: ReturnType<typeof setTimeout>
}

export type ScheduledTask<T> = {
  key: string
  laneKey: string
  route: string
  priority: WslTranscriptFsTaskPriority
  operation: (signal: AbortSignal) => Promise<T>
  onAbandonedResult?: (value: T) => void
  controller: AbortController
  waiters: Set<TaskWaiter<T>>
  state: 'queued' | 'running' | 'settled'
  deadlineTimer?: ReturnType<typeof setTimeout>
  slotTimer?: ReturnType<typeof setTimeout>
  /** Start time ties settlement to the correct quarantine incident. */
  startedAt?: number
}
