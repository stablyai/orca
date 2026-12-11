import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'

export type AcpSessionActivityObserver = {
  /** Begins polling and emission after a deferred attach load completes. */
  start?(): void
  /** Suspends polling and emission while downstream journal writes are backpressured. */
  pause?(): void
  /** Resumes polling once backpressure clears. */
  resume?(): void
  /** Called when the lane's active turn opens or closes. */
  onTurnChange?(openTurnId: string | null): void
  /** Called when substantive non-retry foreground output arrives for the active turn. */
  onSubstantiveOutput?(): void
  dispose(): void
}

export type AcpSessionActivityObserverFactory = (input: {
  launch: Pick<AcpStructuredLaunch, 'args' | 'env'>
  providerSessionId: string
  pid: () => number | undefined
  emit: (method: string, params: unknown) => void
  now: () => number
  /** Seed initial cursors at attach start, deferring polling/emission until `start()`. */
  deferred?: boolean
}) => AcpSessionActivityObserver | null
