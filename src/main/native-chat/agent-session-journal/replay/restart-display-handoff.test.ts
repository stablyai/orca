import { expect, it } from 'vitest'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isAdmissibleAgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-schemas'
import {
  agentSessionMessagePayload,
  agentSessionSendBodyFingerprint
} from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession as reduce
} from '../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { projectStructuredAgentSessionMessages as project } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { createStructuredAgentSessionMessageProjection } from '../../../../shared/agent-session/view/structured-agent-session-message-stream'
import { createStructuredQuestionProjection } from '../../../../shared/native-chat/transcript/messages/structured-agent-question-projection'
import { projectStructuredOrcaCardItem } from '../../../../shared/structured-automation-saved-projection'
import { buildAgentSessionHandoffContext } from '../../../../shared/native-chat/transcript/agent-session-handoff-context'
import { projectNativeChatTranscriptMessages } from '../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { projectSavedChatContextItems } from '../../conversation-context/agent-session-saved-prompt-text'
import { restartContinuationEnvelope } from '../../agent-session-wire/recovery/structured-agent-session-restart-continuation-envelope'

it('keeps restart attribution through replay without changing agent bytes or hiding a human copy', () => {
  const prompt =
    "Orca restarted, so your previous reply was cut off partway through. Before continuing, check whether your most recent action completed — don't repeat it if it did. Then carry on."
  const success =
    'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.'
  const { body, envelope } = restartContinuationEnvelope('s', 1, {}, 'resume')
  const untagged: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: prompt }]
  }
  expect(agentSessionMessagePayload(body)).toEqual(untagged)
  expect(envelope.payloadFingerprint).toBe(agentSessionSendBodyFingerprint('s', untagged))
  const item = (
    sequence: number,
    itemId: string,
    body: AgentJournalRenderItem['body']
  ): AgentJournalRenderItem => ({ itemId, sequence, revision: 1, observedAt: sequence, body })
  const resume = item(2, 'orca:resume', body)
  const note = item(3, 'orca:restart-continuation%3As%3A3', { kind: 'status', text: success })
  const cursor = { epoch: 'e', sequence: 2 }
  const page = {
    sessionId: 's',
    epoch: 'e',
    direction: 'tail' as const,
    items: [resume],
    removedItemIds: [],
    submissions: [],
    window: { oldest: cursor, newest: cursor, nextCursor: cursor },
    hasOlder: true,
    hasNewer: false
  }
  const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value))
  expect(isAdmissibleAgentJournalRenderItem(wire(resume))).toBe(true)
  const snapshot = reduce(
    EMPTY_STRUCTURED_AGENT_SESSION,
    wire({ type: 'event', event: { type: 'snapshot', sessionId: 's', fence: 1, page } })
  )
  const delta = reduce(
    snapshot,
    wire({
      type: 'event',
      event: {
        type: 'batch',
        sessionId: 's',
        batch: {
          cursor: { ...cursor, sequence: 3 },
          items: [{ ...resume, revision: 2 }, note],
          removedItemIds: [],
          submissions: []
        }
      }
    })
  )
  const older = reduce(
    delta,
    wire({
      type: 'older-page',
      requestedCursor: cursor,
      page: { ...page, direction: 'before', items: [item(1, 'orca:older', body)] }
    })
  )
  expect(older.items.map((row) => row.itemId)).toEqual(['orca:older', 'orca:resume', note.itemId])
  const retained = reduce(
    older,
    wire({
      type: 'event',
      event: {
        type: 'batch',
        sessionId: 's',
        batch: {
          cursor: { ...cursor, sequence: 4 },
          items: [],
          removedItemIds: [note.itemId],
          submissions: []
        }
      }
    })
  )
  expect(retained.items.map((row) => row.itemId)).toEqual(['orca:older', 'orca:resume'])
  const desktop = createStructuredQuestionProjection(projectStructuredOrcaCardItem)
  const stream = createStructuredAgentSessionMessageProjection(desktop.messages)
  for (const state of [snapshot, delta, older, retained]) {
    const rows = stream(state.items, [], [])
    expect(rows[0]?.restartContinuation).toBe(true)
    expect(projectNativeChatTranscriptMessages(rows).map((row) => row.id)).toEqual(
      state === snapshot || state === retained ? [] : [note.itemId]
    )
  }
  const expected = `[user] ${prompt}\n\n[system] ${success}`
  for (const items of [delta.items, [{ ...resume, body: untagged }, note]]) {
    const host = project(items, [], [], projectSavedChatContextItems)
    // Both renderer fallbacks serialize the controller's messages.
    for (const rows of [host, project(items, [], [], desktop.messages), stream(items, [], [])]) {
      expect(buildAgentSessionHandoffContext(rows)).toBe(expected)
    }
    expect(
      buildAgentSessionHandoffContext(
        project(items.slice(0, 1), [], [], projectSavedChatContextItems)
      )
    ).toBe(`[user] ${prompt}`)
  }
  const human = item(4, 'orca:copy', { ...untagged, typedBy: { by: 'host' } })
  for (const dispatchState of ['accepted', 'pending', 'unknown', 'rejected'] as const) {
    const submission: AgentJournalSubmission = {
      clientMessageId: 'copy',
      dispatchState,
      fence: 1,
      submittedAt: 4,
      resolvedAt: dispatchState === 'pending' ? null : 5,
      reason: null,
      providerItemId: null,
      payloadFingerprint: envelope.payloadFingerprint
    }
    const rows = stream([...delta.items, human], [], [submission])
    const copy = projectNativeChatTranscriptMessages(rows).at(-1)
    expect(copy).toMatchObject({ id: human.itemId, role: 'user', blocks: untagged.blocks })
    expect(copy?.restartContinuation).toBeUndefined()
    expect(copy?.unsent).toBe(dispatchState === 'rejected' ? true : undefined)
    expect(copy?.deliveryState).toBe(
      dispatchState === 'pending' || dispatchState === 'unknown' ? dispatchState : undefined
    )
  }
})
