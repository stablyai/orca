export type WorkerDockHarnessEvent = {
  action: 'remote-stop' | 'stop-all' | 'stop' | 'clear' | 'clear-all' | 'open'
  id: string
}
export type WorkerDockHarnessApi = {
  events: WorkerDockHarnessEvent[]
  start: (title: string) => void
  /** Adds a failure that can be cleared, so a second one brings Clear failed into the footer. */
  fail: (title: string) => void
  finish: (id: string) => void
  /** Sets or clears a row's progress note in place, which adds or drops its second line. */
  note: (id: string, note: string | undefined) => void
  /** Every detail read asked of the host, by anchor. */
  reads: string[]
  /** Holds detail reads until released; a stale release answers them with nothing new. */
  holdReads: () => void
  releaseReads: (stale: boolean) => void
}
declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Window requires declaration merging.
  interface Window {
    __workerDockHarnesses?: WorkerDockHarnessApi[]
  }
}
