import type { PiRpcSession } from '../rpc-session'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { PI_RELOAD_SUCCESS_TEXT, type PiReloadStatus } from './rpc-reload-extension'

export type PiRpcReloadSessionDeps = {
  generation: string
  sessionId: string
  isOpenAndLive: () => boolean
  hasInFlightTurn: () => boolean
  emitStatus: (event: ProviderTimelineEvent) => void
  refreshAfterReload: (generation: string) => Promise<void>
  onReloaded?: () => void
  logger: StructuredAgentSessionLogger
}

/** Handles /reload status frames from the Pi bridge extension and defers post-reload refresh until idle. */
export class PiRpcReloadCoordinator {
  private pendingRefresh = false
  private noticeOrdinal = 0

  constructor(private readonly deps: PiRpcReloadSessionDeps) {}

  receive(status: PiReloadStatus): void {
    if (!this.deps.isOpenAndLive()) {
      return
    }
    const item = `reload:${this.deps.generation}:${++this.noticeOrdinal}`
    const tone = status.kind === 'error' ? 'warning' : 'info'
    const text = status.kind === 'error' ? status.message : PI_RELOAD_SUCCESS_TEXT
    this.deps.emitStatus({
      type: 'item.close',
      item,
      body: { kind: 'status', tone, text },
      join: { scope: AGENT_JOURNAL_THREAD_SCOPE }
    })
    if (status.kind === 'error') {
      return
    }
    // Wait for the /reload prompt to settle so Pi finishes extendResourcesFromExtensions before get_commands.
    if (this.deps.hasInFlightTurn()) {
      this.pendingRefresh = true
      return
    }
    this.runRefresh()
  }

  flushPending(): void {
    if (!this.pendingRefresh) {
      return
    }
    this.pendingRefresh = false
    this.runRefresh()
  }

  private runRefresh(): void {
    this.deps.onReloaded?.()
    void this.deps.refreshAfterReload(this.deps.generation).catch((error: unknown) =>
      this.deps.logger.warn('Pi post-reload refresh failed', {
        scope: 'pi-reload',
        sessionId: this.deps.sessionId,
        error
      })
    )
  }
}

export async function refreshPiSessionCommands(session: PiRpcSession | undefined): Promise<void> {
  if (
    session?.openedLink &&
    !session.requestedClose &&
    !session.failure &&
    !session.connection.closed
  ) {
    await session.startup.refreshCommands()
  }
}

export function createPiSessionReloadCoordinator(
  session: PiRpcSession,
  logger: StructuredAgentSessionLogger,
  isCurrent: () => boolean,
  onReloaded?: () => void
): PiRpcReloadCoordinator {
  return new PiRpcReloadCoordinator({
    generation: session.generation,
    sessionId: session.input.identity.sessionId,
    isOpenAndLive: () =>
      Boolean(session.openedLink) &&
      !session.requestedClose &&
      !session.failure &&
      !session.connection.closed &&
      isCurrent(),
    hasInFlightTurn: () => session.turns.holdsDispatch || session.turns.working,
    emitStatus: (event) => {
      if (!session.turns.delivery.hold([event])) {
        session.lane.apply([event])
      }
    },
    refreshAfterReload: (generation) => session.startup.refreshAfterReload(generation),
    onReloaded,
    logger
  })
}
