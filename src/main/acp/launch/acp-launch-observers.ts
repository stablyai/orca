import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'

export type AcpSettledTurnHistory = {
  sessionId: string
  turnId: string
  sink: StructuredAgentSessionEventSink
  assertCurrent: () => void
}

export type AcpTurnRetryObserver = {
  /** Clears any visible retry hint after live substantive output arrives from the root session. */
  progress(assistantMessageId?: string): void
  /** Confirm discarded attempts after the turn's last text flush has been admitted. */
  settled?(history: AcpSettledTurnHistory): Promise<void>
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
  /** Begins polling and emission after a deferred attach load completes. */
  start?(): void
  /** Suspends transcript polling and emission while downstream journal writes are backpressured. */
  pause?(): void
  /** Resumes transcript polling and triggers a catch-up pass once backpressure clears. */
  resume?(): void
  dispose(): void
}

export type AcpChildSessionObserverFactory = (input: {
  launch: Pick<AcpStructuredLaunch, 'args' | 'env'>
  providerSessionId: string
  emit: (method: string, params: unknown) => void
  now: () => number
  /** Seed initial cursors at attach start, deferring polling/emission until `start()`. */
  deferred?: boolean
  /** True when attaching to an existing provider session (including kept-agent restores). */
  reopening?: boolean
  isParentTurnOpen?: () => boolean
  onBackgroundCommandsStopped?: (stoppedAt: number) => void
}) => AcpChildSessionObserver | null
