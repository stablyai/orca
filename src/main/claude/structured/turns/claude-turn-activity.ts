import {
  createClaudeProviderActivityReader,
  type ProviderFrameActivityUpdate
} from '../../../native-chat/agent-session-wire/providers/provider-frame-activity'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { claudeProviderFrameKind } from '../launch/claude-structured-provider-fallback'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import type { ClaudeOpenTurn } from './claude-open-turn'
import { claudeStreamTurnSource, isRootClaudeFrame } from './claude-turn-opening'

type ClaudeActivityEvent = Extract<
  ClaudeStructuredSessionEvent,
  { type: 'message' | 'provider-frame' }
>

export function createClaudeTurnActivityPublisher(
  turn: ClaudeOpenTurn,
  sink: StructuredAgentSessionEventSink
): {
  publish: (event: ClaudeActivityEvent) => void
  reset: () => void
} {
  let readActivity = createClaudeProviderActivityReader()
  let activeTurnId: string | null = null
  const readEvent = (event: ClaudeActivityEvent): ProviderFrameActivityUpdate => {
    if (event.type === 'message' && !isRootClaudeFrame(event.message)) {
      return undefined
    }
    return event.type === 'message'
      ? readActivity(claudeProviderFrameKind(event.message), event.message, event.observedAt)
      : readActivity(event.kind, event.payload)
  }
  return {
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
        sink.setActivity?.({
          turnId,
          text: activity.text,
          ...(activity.retry ? { retry: activity.retry } : {})
        })
      } else if (activity === null && activeTurnId === turnId) {
        activeTurnId = null
        sink.setActivity?.(null)
      }
    },
    reset: () => {
      readActivity = createClaudeProviderActivityReader()
      activeTurnId = null
    }
  }
}
