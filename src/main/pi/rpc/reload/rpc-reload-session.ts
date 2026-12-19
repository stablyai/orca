import type { PiRpcSession } from '../rpc-session'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { PiRpcPrompt } from '../prompts/rpc-prompt'
import {
  PI_RELOAD_COMMAND_NAME,
  PI_RELOAD_SUCCESS_TEXT,
  type PiReloadStatus
} from './rpc-reload-extension'

const PI_RELOAD_PROMPT = /^\/reload(?:\s|$)/

export const PI_RELOAD_STALE_CONTROLS_TEXT =
  'Pi reloaded, but its commands and options could not be refreshed. Restart the chat if they look out of date.'

export function isPiReloadPrompt(prompt: Pick<PiRpcPrompt, 'message'>): boolean {
  return PI_RELOAD_PROMPT.test(prompt.message.trim())
}

/** /reload reaches the model unless Pi loaded a command of that name, so refuse it otherwise. */
export function piReloadPromptUnavailable(
  prompt: Pick<PiRpcPrompt, 'message'>,
  commands: readonly AgentSessionSlashCommand[] | undefined
): boolean {
  return (
    isPiReloadPrompt(prompt) &&
    commands?.some((command) => command.name === PI_RELOAD_COMMAND_NAME) !== true
  )
}

export type PiRpcReloadSessionDeps = {
  generation: string
  sessionId: string
  isOpenAndLive: () => boolean
  /** Live connection whose open has not finished; a reattached child reports /reload in this window. */
  isOpening: () => boolean
  hasInFlightTurn: () => boolean
  emitStatus: (event: ProviderTimelineEvent) => void
  refreshAfterReload: (generation: string) => Promise<boolean>
  onReloaded?: () => void
  logger: StructuredAgentSessionLogger
}

/** Handles /reload status frames from the Pi bridge extension and defers post-reload refresh until idle. */
export class PiRpcReloadCoordinator {
  private pendingRefresh = false
  private readonly openingStatuses: PiReloadStatus[] = []
  private noticeOrdinal = 0

  constructor(private readonly deps: PiRpcReloadSessionDeps) {}

  receive(status: PiReloadStatus): void {
    if (!this.deps.isOpenAndLive()) {
      if (this.deps.isOpening()) {
        this.openingStatuses.push(status)
      }
      return
    }
    this.deliver(status)
  }

  /** The chat finished opening: report what the kept child announced while it was still attaching. */
  opened(): void {
    for (const status of this.openingStatuses.splice(0)) {
      if (this.deps.isOpenAndLive()) {
        this.deliver(status)
      }
    }
  }

  private deliver(status: PiReloadStatus): void {
    this.notice(
      status.kind === 'error' ? 'warning' : 'info',
      status.kind === 'error' ? status.message : PI_RELOAD_SUCCESS_TEXT
    )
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
    // Another turn settling must not spend the refresh the /reload prompt still owes us.
    if (!this.pendingRefresh || this.deps.hasInFlightTurn()) {
      return
    }
    this.pendingRefresh = false
    this.runRefresh()
  }

  private runRefresh(): void {
    this.deps.onReloaded?.()
    void this.deps.refreshAfterReload(this.deps.generation).then(
      (refreshed) => {
        // Say so when the chat still runs on its pre-reload controls instead of reporting success alone.
        if (!refreshed && this.deps.isOpenAndLive()) {
          this.notice('warning', PI_RELOAD_STALE_CONTROLS_TEXT)
        }
      },
      (error: unknown) =>
        this.deps.logger.warn('Pi post-reload refresh failed', {
          scope: 'pi-reload',
          sessionId: this.deps.sessionId,
          error
        })
    )
  }

  private notice(tone: 'info' | 'warning', text: string): void {
    this.deps.emitStatus({
      type: 'item.close',
      item: `reload:${this.deps.generation}:${++this.noticeOrdinal}`,
      body: { kind: 'status', tone, text },
      join: { scope: AGENT_JOURNAL_THREAD_SCOPE }
    })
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
    isOpening: () =>
      !session.openedLink &&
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
