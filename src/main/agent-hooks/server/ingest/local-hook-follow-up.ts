import { terminalHook } from '../../../telemetry/existing-session-start'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { firstHookHeardObserver } from '../../../telemetry/agent-hook-telemetry'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { AssistantMessageRetries } from '../turns/assistant-message-retries'
import type { ClaudeHelperKills } from '../turns/claude-helper-kills'
import type { StopReplyReads } from '../turns/stop-reply-reads'
import type { AgentStatusApplier } from './agent-status-applier'
import type { IncomingAgentHookEvent } from './incoming-hook-event'
import { type NormalizedLocalHook, stampReplayedHookTimestamp } from './normalized-local-hook'
import type { StatusApplication } from './status-application'

/** Applies a local hook, then reads the reply text it did not carry and a Droid Stop's verdict. */
export class LocalHookFollowUp {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'get'>
      applier: Pick<AgentStatusApplier, 'apply'>
      helperKills: Pick<ClaudeHelperKills, 'whileApplying'>
      assistantMessageRetries: Pick<AssistantMessageRetries, 'schedule'>
      stopReplyReads: Pick<StopReplyReads, 'follow'>
    }
  ) {}

  applyLive(
    source: AgentHookSource,
    body: unknown,
    event: IncomingAgentHookEvent,
    normalized: NormalizedLocalHook,
    landsHeldStop = false
  ): EnrichedAgentHookEventPayload | undefined {
    const rowBefore = this.parts.rows.get(event.paneKey)
    const enriched = this.apply(event, normalized.onAccepted, {
      landHeldStop: landsHeldStop
        ? undefined
        : (held) =>
            this.applyLive(source, body, held, { ...normalized, onAccepted: undefined }, true)
    })
    if (!enriched) {
      return undefined
    }
    // A refused hook must not retry onto, or end the read of, the row it lost to.
    if (enriched !== rowBefore) {
      terminalHook(enriched, event.providerSession?.transcriptPath)
      firstHookHeardObserver.onHook?.(enriched.payload.agentType, 'local', enriched.paneKey)
      if (!normalized.stopTranscriptPath) {
        this.parts.assistantMessageRetries.schedule(source, body, enriched)
      }
    }
    this.parts.stopReplyReads.follow(source, body, rowBefore, enriched, normalized)
    return enriched
  }

  /** Spool replay applies with its recorded receipt, then follows up on a Stop's reply the same way. */
  applyReplay(
    source: AgentHookSource,
    body: unknown,
    event: AgentHookEventPayload,
    normalized: NormalizedLocalHook,
    receivedAt: number
  ): EnrichedAgentHookEventPayload | undefined {
    const rowBefore = this.parts.rows.get(event.paneKey)
    const replay = stampReplayedHookTimestamp(event, receivedAt, rowBefore)
    const enriched = this.apply(replay, normalized.onAccepted, { observedAt: receivedAt })
    if (enriched) {
      this.parts.stopReplyReads.follow(source, body, rowBefore, enriched, normalized)
    }
    return enriched
  }

  private apply(
    incoming: IncomingAgentHookEvent,
    onAccepted: (() => void) | undefined,
    application: StatusApplication
  ): EnrichedAgentHookEventPayload | undefined {
    return this.parts.helperKills.whileApplying(incoming, application.observedAt, (accept) =>
      this.parts.applier.apply(incoming, {
        ...application,
        onAccepted: () => {
          onAccepted?.()
          accept()
        }
      })
    )
  }
}
