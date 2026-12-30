import {
  createClaudeProviderActivityReader,
  type ProviderFrameActivityUpdate
} from '../../../native-chat/agent-session-wire/providers/provider-frame-activity'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { claudeProviderFrameKind } from '../launch/claude-structured-provider-fallback'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import type { ClaudeOpenTurn } from './claude-open-turn'
import { claudeStreamTurnSource, isRootClaudeFrame } from './claude-turn-opening'
import { createClaudeTurnSilence } from './claude-turn-silence'

type ClaudeActivityEvent = Extract<
  ClaudeStructuredSessionEvent,
  { type: 'message' | 'provider-frame' }
>

export function createClaudeTurnActivityPublisher(
  turn: ClaudeOpenTurn,
  sink: StructuredAgentSessionEventSink,
  toolRuns: () => boolean
): {
  /** Every frame, before it is read. */
  frame: () => void
  publish: (event: ClaudeActivityEvent) => void
  reset: () => void
  dispose: () => void
} {
  let readActivity = createClaudeProviderActivityReader()
  let activeTurnId: string | null = null
  let compacting = false
  const silence = createClaudeTurnSilence({
    waitingTurn: () => (turn.command || compacting || toolRuns() ? null : turn.id),
    setActivity: (activity) => sink.setActivity?.(activity)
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
    frame: () => {
      // An imported transcript has no reader for live activity.
      if (sink.setActivity) {
        silence.frame()
      }
    },
    publish: (event) => {
      if (turn.id !== activeTurnId) {
        readActivity = createClaudeProviderActivityReader()
        activeTurnId = null
        compacting = false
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
        compacting = activity.retry === undefined
        silence.waitUntil(activity.retry?.retryAt ?? null)
        sink.setActivity?.({
          turnId,
          text: activity.text,
          ...(activity.retry ? { retry: activity.retry } : {})
        })
      } else if (activity === null && activeTurnId === turnId) {
        activeTurnId = null
        compacting = false
        silence.waitUntil(null)
        sink.setActivity?.(null)
      }
    },
    reset: () => {
      readActivity = createClaudeProviderActivityReader()
      activeTurnId = null
      compacting = false
      silence.waitUntil(null)
    },
    dispose: silence.stop
  }
}
