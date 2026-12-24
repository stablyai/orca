import type { AgentSessionCloseObserver } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { AgentSessionAcquisitionRootExitObservedError } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  closeAllCodexSessions,
  closeCodexPublishedSession,
  closeCodexSession
} from './codex-structured-session-close'
import type {
  CodexAcquisitionRegistry,
  CodexSession,
  CodexStructuredSessionEvent
} from './codex-structured-session-state'

export type CodexStructuredSessionTeardownDeps = {
  sessions: Map<string, CodexSession>
  acquisitions: CodexAcquisitionRegistry
  onEvent?: (event: CodexStructuredSessionEvent) => void
  logger?: StructuredAgentSessionLogger
  forgetNotificationRetries: (sessionId: string) => void
  forgetMcpSignIn?: (sessionId: string) => void
}

export class CodexStructuredSessionTeardown {
  /** Exited chats still refuse rewind until they reopen, without keeping their session. */
  private readonly releasedLegacy = new BoundedMap<string, true>({ maxEntries: 2_048 })

  constructor(private readonly deps: CodexStructuredSessionTeardownDeps) {}

  hasLegacyHistory = (sessionId: string): boolean => {
    const session = this.deps.sessions.get(sessionId)
    return session ? session.historyMode === 'legacy' : this.releasedLegacy.has(sessionId)
  }

  close = async (sessionId: string, observeClose?: AgentSessionCloseObserver): Promise<boolean> => {
    this.deps.acquisitions.endings.retire(sessionId)
    const connection =
      this.deps.sessions.get(sessionId)?.connection ??
      this.deps.acquisitions.get(sessionId)?.window.connection
    try {
      const closed = this.settled(
        sessionId,
        await closeCodexSession(
          sessionId,
          this.deps.sessions,
          this.deps.acquisitions,
          this.deps.onEvent,
          this.deps.logger,
          true
        )
      )
      if (
        closed &&
        connection?.closeResult?.killDelivered &&
        connection.closeResult.root !== 'exited'
      ) {
        throw new AgentSessionAcquisitionRootExitObservedError(
          new Error('codex writer killed'),
          'kill-delivered'
        )
      }
      if (closed && connection?.processTreeUnproven) {
        // Root exit settles the close; report unproven descendants separately.
        throw new AgentSessionAcquisitionRootExitObservedError(
          new Error('codex app-server exited, but its process tree was not proven gone')
        )
      }
      return closed
    } finally {
      const activeConnection =
        connection ??
        this.deps.sessions.get(sessionId)?.connection ??
        this.deps.acquisitions.get(sessionId)?.window.connection
      const result = activeConnection?.closeResult
      const outcomeLost = activeConnection?.relay?.outcomeLost?.() === true
      observeClose?.(
        result || outcomeLost
          ? {
              ...(result ? { root: result.root, workload: result.tree ?? 'unverifiable' } : {}),
              ...(outcomeLost ? { outcomeLost: true as const } : {})
            }
          : undefined
      )
    }
  }

  forceClose = async (
    sessionId: string,
    observeClose?: AgentSessionCloseObserver
  ): Promise<boolean> => {
    const connection =
      this.deps.sessions.get(sessionId)?.connection ??
      this.deps.acquisitions.get(sessionId)?.window.connection
    try {
      const closed = await closeCodexSession(
        sessionId,
        this.deps.sessions,
        this.deps.acquisitions,
        this.deps.onEvent,
        this.deps.logger,
        false
      )
      this.settled(sessionId, closed)
      if (
        closed &&
        connection?.closeResult?.killDelivered &&
        connection.closeResult.root !== 'exited'
      ) {
        throw new AgentSessionAcquisitionRootExitObservedError(
          new Error('codex writer killed'),
          'kill-delivered'
        )
      }
      return closed
    } finally {
      const activeConnection =
        connection ??
        this.deps.sessions.get(sessionId)?.connection ??
        this.deps.acquisitions.get(sessionId)?.window.connection
      if (activeConnection?.relay?.outcomeLost?.() === true) {
        observeClose?.({ outcomeLost: true })
      }
    }
  }

  /** Ownership checks prevent stale callers from killing replacement children. */
  forceCloseUnexpected = (
    sessionId: string,
    fence: number,
    acquisitionGeneration: string,
    reason: Error
  ): Promise<boolean> => {
    const session = this.deps.sessions.get(sessionId)
    if (
      !session ||
      session.ended ||
      session.fence !== fence ||
      session.acquisitionGeneration !== acquisitionGeneration
    ) {
      return Promise.resolve(false)
    }
    return closeCodexPublishedSession(this.deps.sessions, sessionId, this.deps.onEvent, {
      requestedClose: false,
      expectedFence: fence,
      expectedAcquisitionGeneration: acquisitionGeneration,
      unexpectedReason: reason
    }).then((closed) => this.settled(sessionId, closed))
  }

  acknowledgeRelease = (sessionId: string): void => {
    const session = this.deps.sessions.get(sessionId)
    // An unproven close stays indexed for retry.
    if (session?.ended && session.connection.closed) {
      this.deps.sessions.delete(sessionId)
      if (session.historyMode === 'legacy') {
        this.releasedLegacy.set(sessionId, true)
      } else {
        this.releasedLegacy.delete(sessionId)
      }
    }
  }

  closeAll = (): Promise<void> =>
    closeAllCodexSessions(this.deps.sessions, this.deps.acquisitions, (sessionId) =>
      this.close(sessionId)
    )

  private settled(sessionId: string, closed: boolean): boolean {
    if (closed) {
      this.releasedLegacy.delete(sessionId)
      this.deps.forgetNotificationRetries(sessionId)
      this.deps.forgetMcpSignIn?.(sessionId)
    }
    return closed
  }
}
