import {
  hasPendingAgentResultText,
  preparePendingGrokResultDiscovery
} from '#shared/agent-hook-listener/providers/grok/grok-result-discovery'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { pickHostTurnEnd } from '#shared/agent-status/contracts/agent-status-types'
import type { IncomingAgentHookEvent } from '../ingest/incoming-hook-event'
import type { LocalHookAdmission } from '../ingest/local-hook-admission'
import type { NormalizedLocalHook } from '../ingest/normalized-local-hook'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import {
  ASSISTANT_MESSAGE_RETRY_ATTEMPTS,
  ASSISTANT_MESSAGE_RETRY_MS
} from './assistant-message-retry-timing'

/** Re-reads a hook whose reply text was not written yet, until the row has it. */
export class AssistantMessageRetries {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly rows: HookListenerState['lastStatusByPaneKey'],
    private readonly host: {
      serverOpen: () => boolean
      statusHooksEnabled: () => boolean
      localHooks: Pick<LocalHookAdmission, 'accepts'>
      /** Ends every pending reply read of the pane, this one's timer included. */
      cancelPending: (paneKey: string) => void
      normalize: (source: AgentHookSource, body: unknown) => NormalizedLocalHook
      apply: (event: IncomingAgentHookEvent, onAccepted?: () => void) => void
    }
  ) {}

  clear(paneKey: string): void {
    clearTimeout(this.timers.get(paneKey))
    this.timers.delete(paneKey)
  }

  clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
  }

  schedule(
    source: AgentHookSource,
    body: unknown,
    original: EnrichedAgentHookEventPayload,
    attempt = 1,
    discoveryReady = false
  ): void {
    if (
      original.payload.lastAssistantMessage ||
      !hasPendingAgentResultText(source, body, original.payload.state) ||
      attempt > ASSISTANT_MESSAGE_RETRY_ATTEMPTS
    ) {
      return
    }
    this.host.cancelPending(original.paneKey)
    if (!discoveryReady) {
      const discovery = preparePendingGrokResultDiscovery(source, body)
      if (discovery) {
        // Discovery may outlast flush timers; retry as soon as it completes.
        void discovery
          .then(() => {
            if (this.host.serverOpen()) {
              this.apply(source, body, original, 1, true)
            }
          })
          .catch((err) => {
            console.error('[agent-hooks] Grok result discovery failed:', err)
          })
        return
      }
    }
    const timer = setTimeout(() => {
      try {
        this.timers.delete(original.paneKey)
        this.apply(source, body, original, attempt + 1, discoveryReady)
      } catch (err) {
        console.error('[agent-hooks] assistant message retry failed:', err)
      }
    }, ASSISTANT_MESSAGE_RETRY_MS)
    this.timers.set(original.paneKey, timer)
    timer.unref?.()
  }

  private apply(
    source: AgentHookSource,
    body: unknown,
    original: EnrichedAgentHookEventPayload,
    nextAttempt: number,
    requireExactOriginal: boolean
  ): void {
    const current = this.rows.get(original.paneKey)
    if (
      !this.host.statusHooksEnabled() ||
      !this.host.localHooks.accepts(source, body, original.paneKey) ||
      !current ||
      (requireExactOriginal && current !== original) ||
      current.payload.agentType !== original.payload.agentType ||
      current.payload.prompt !== original.payload.prompt ||
      current.payload.lastAssistantMessage
    ) {
      return
    }
    const normalized = this.host.normalize(source, body)
    if (!normalized.event?.payload.lastAssistantMessage) {
      this.schedule(source, body, original, nextAttempt, requireExactOriginal)
      return
    }
    // Stop can precede transcript flush; retries add text while preserving the same turn end.
    this.host.apply({ ...normalized.event, ...pickHostTurnEnd(current) }, normalized.onAccepted)
  }
}
