import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-wire'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'

export type AcpTurnRetryObserver = {
  /** Clears any visible retry hint after live substantive output arrives from the root session. */
  progress(): void
  dispose(): void
}

export type AcpTurnRetryObserverFactory = (input: {
  launch: Pick<AcpStructuredLaunch, 'args' | 'env' | 'sessionStoreArgs'> & { cwd?: string }
  providerSessionId: string
  pid?: number
  now: () => number
  publish: (activity: Omit<AgentSessionTurnActivity, 'turnId'> | null) => void
}) => AcpTurnRetryObserver | null

export type AcpChildSessionObserver = {
  /** Signals a live root session update that may have created or changed child sessions. */
  observeUpdate(update: unknown): void
  observeBackgroundCommands?(live: boolean): void
  /** Live helper-agent background command state for model-wait hold and post-exit grace. */
  helperBackgroundCommand?(): { running: boolean; endedAt?: number }
  /** Begins polling and emission after a deferred attach load completes. */
  start?(): void
  /** Suspends transcript polling and emission while downstream journal writes are backpressured. */
  pause?(): void
  /** Resumes transcript polling and triggers a catch-up pass once backpressure clears. */
  resume?(): void
  dispose(): void
}

export type AcpChildSessionObserverFactory = (input: {
  launch: Pick<AcpStructuredLaunch, 'args' | 'env'> &
    Partial<Pick<AcpStructuredLaunch, 'backgroundTaskStop'>>
  providerSessionId: string
  emit: (method: string, params: unknown) => void
  now: () => number
  /** Seed initial cursors at attach start, deferring polling/emission until `start()`. */
  deferred?: boolean
  /** True when attaching to an existing provider session (including kept-agent restores). */
  reopening?: boolean
  isParentTurnOpen?: () => boolean
  /** Running task IDs restated across a kept-agent restart that need pre-EOF log reconciliation. */
  carriedBackgroundTaskIds?: () => readonly string[]
  onBackgroundCommandsStopped?: (stoppedAt: number) => void
}) => AcpChildSessionObserver | null
