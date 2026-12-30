import {
  createClaudeProviderActivityReader,
  type ProviderFrameActivityUpdate
} from '../../../native-chat/agent-session-wire/providers/provider-frame-activity'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { claudeProviderFrameKind } from '../launch/claude-structured-provider-fallback'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-turn-activity-wire'
import type { ClaudeOpenTurn } from './claude-open-turn'
import { claudeStreamTurnSource, isRootClaudeFrame } from './claude-turn-opening'
import { createClaudeTurnSilence } from './claude-turn-silence'

type ClaudeActivityEvent = Extract<
  ClaudeStructuredSessionEvent,
  { type: 'message' | 'provider-frame' }
>

export function createClaudeTurnActivityPublisher(
  turn: ClaudeOpenTurn,
  sink: StructuredAgentSessionEventSink
): {
  /** A frame before it is read, or a person's answer. */
  alive: () => void
  publish: (event: ClaudeActivityEvent) => void
  reset: () => void
  /** Until the next sign of life. */
  stopCounting: () => void
} {
  let readActivity = createClaudeProviderActivityReader()
  let activeTurnId: string | null = null
  let shown: AgentSessionTurnActivity | null = null
  const silence = createClaudeTurnSilence({
    turnRuns: () => turn.id !== null,
    onSilent: (silent) => {
      const turnId = turn.id
      const current = turnId !== null && shown?.turnId === turnId ? shown : null
      sink.setActivity?.(
        silent && turnId !== null ? { ...(current ?? { turnId, text: '' }), silent: true } : current
      )
    }
  })
  const readEvent = (event: ClaudeActivityEvent): ProviderFrameActivityUpdate => {
    if (event.type === 'message' && !isRootClaudeFrame(event.message)) {
      return undefined
    }
    return event.type === 'message'
      ? readActivity(claudeProviderFrameKind(event.message), event.message, event.observedAt)
      : readActivity(event.kind, event.payload)
  }
  return {
    alive: () => {
      // An imported transcript has no reader for live activity.
      if (sink.setActivity) {
        silence.alive()
      }
    },
    publish: (event) => {
      if (turn.id !== activeTurnId) {
        readActivity = createClaudeProviderActivityReader()
        activeTurnId = null
      }
      const activity = readEvent(event)
      if (
        event.type === 'message' &&
        event.startedSend &&
        isRootClaudeFrame(event.message) &&
        activity
      ) {
        turn.ensureOpen(
          event.message,
          claudeStreamTurnSource(event.message),
          event.observedAt ?? Date.now()
        )
      }
      const turnId = turn.id
      if (turnId === null) {
        readActivity = createClaudeProviderActivityReader()
        activeTurnId = null
        return
      }
      if (activity) {
        activeTurnId = turnId
        shown = {
          turnId,
          text: activity.text,
          ...(activity.retry ? { retry: activity.retry } : {})
        }
        sink.setActivity?.(shown)
      } else if (activity === null && activeTurnId === turnId) {
        activeTurnId = null
        shown = null
        sink.setActivity?.(null)
      }
    },
    reset: () => {
      readActivity = createClaudeProviderActivityReader()
      activeTurnId = null
      shown = null
    },
    stopCounting: silence.stop
  }
}
