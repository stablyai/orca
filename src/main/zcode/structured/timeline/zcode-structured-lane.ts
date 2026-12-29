import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { createProviderTimelineAssembler } from '../../../native-chat/agent-session-timeline/provider-timeline-assembler'
import type { ProviderTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import { createLegacyProviderTimelineIdentityScheme } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { StructuredAgentSessionCommandRun } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { ZcodeSubagentTracker, type ZcodeSubagentObserver } from './zcode-subagents'
import { ZcodeTimelineTranslator } from './zcode-timeline-translator'

export type ZcodeStructuredLane = {
  readonly translator: ZcodeTimelineTranslator
  readonly subagents: ZcodeSubagentTracker
  readonly openTurnId: string | null
  beginCommand: (command: StructuredAgentSessionCommandRun) => void
  forgetCommand: (turnId: string) => void
  apply: (event: ProviderTimelineEvent, onPublished?: () => void) => { dropped?: string }
  applyAll: (events: readonly ProviderTimelineEvent[]) => void
  isRequestRow: (itemId: string, requestKey: string) => boolean
  finish: (requestedClose: boolean, now?: number) => void
}

export function createZcodeStructuredLane(input: {
  sink: ProviderTimelineSink
  sessionId: string
  generation: string
  providerSessionId: string
  onChildWorkEvidence: ZcodeSubagentObserver
}): ZcodeStructuredLane {
  const namespace = 'zcode'
  const scheme = createLegacyProviderTimelineIdentityScheme({
    agent: 'zcode',
    sessionId: input.sessionId
  })
  const assembler = createProviderTimelineAssembler({
    sink: input.sink,
    sessionId: input.sessionId,
    agent: 'zcode',
    generation: input.generation,
    namespace,
    ownThread: () => input.providerSessionId
  })
  const subagents = new ZcodeSubagentTracker(input.providerSessionId, input.onChildWorkEvidence)
  const translator = new ZcodeTimelineTranslator(input.providerSessionId, subagents)

  let finished = false
  const apply = (event: ProviderTimelineEvent, onPublished?: () => void): { dropped?: string } => {
    const result = assembler.apply(event, onPublished)
    return result.dropped ? { dropped: result.dropped } : {}
  }

  const isRequestRow = (itemId: string, requestKey: string): boolean => {
    const identity = parseAgentJournalItemKey(itemId)
    if (identity?.provider !== 'legacy' || identity.sessionId !== input.sessionId) {
      return false
    }
    const first = scheme.request({ generation: input.generation, key: requestKey, incarnation: 1 })
    const prefix = first.provider === 'legacy' ? first.recordId : null
    return (
      prefix !== null &&
      (identity.recordId === prefix || identity.recordId.startsWith(`${prefix}#`))
    )
  }

  return {
    translator,
    subagents,
    get openTurnId() {
      return assembler.openTurnId
    },
    beginCommand: (command) => assembler.beginCommand(command),
    forgetCommand: (turnId) => assembler.forgetCommand(turnId),
    apply,
    applyAll: (events) => {
      for (const event of events) {
        apply(event)
      }
    },
    isRequestRow,
    finish: (requestedClose, now = Date.now()) => {
      if (finished) {
        return
      }
      finished = true
      try {
        apply({
          type: 'session.ended',
          verdict: requestedClose
            ? { state: 'interrupted', completedAt: now }
            : { state: 'unverifiable' },
          endedAt: now
        })
        assembler.flush()
        subagents.noteSessionEnded(now)
      } finally {
        assembler.dispose()
      }
    }
  }
}
