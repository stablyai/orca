import { expect, it } from 'vitest'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { createNativeChatDisplayProjection } from '../../../shared/native-chat/transcript/messages/structured-agent-question-projection'
import { projectStructuredItemToNativeChat } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { createStructuredAgentSessionMessageProjection } from '../../../shared/agent-session/view/structured-agent-session-message-stream'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { projectStructuredAgentSessionMessages } from '../../../shared/agent-session/view/structured-agent-session-message-projection'
import { projectSavedChatContextItems } from '../conversation-context/agent-session-saved-prompt-text'
import { buildAgentSessionHandoffContext } from '../../../shared/native-chat/transcript/agent-session-handoff-context'

it('isolates restart display from handoff bytes and a later rejected human message', () => {
  const display = createNativeChatDisplayProjection(projectStructuredItemToNativeChat)
  const asked = {
    type: 'text',
    tone: 'notice',
    text: 'Orca asked the agent to continue after the restart.'
  }
  const refused = {
    type: 'text',
    tone: 'error',
    text: "Orca couldn't continue this chat after the restart. Send a message to continue it."
  }
  const guided =
    "Orca restarted. Resume the original unfinished user task with existing commitments and authorization. Check what's completed or still running before repeating actions. Recover needed interrupted work, re-ask only necessary unanswered questions, and continue until done or genuinely blocked.\n\nYour question to the user was still waiting for an answer when Orca stopped. A tool result saying the user doesn't want to proceed came from that shutdown, not from the user. Treat the question as unanswered and ask it again if you still need the answer."
  const message = (text: string, role: 'user' | 'assistant' = 'user'): AgentJournalMessageItem => ({
    kind: 'message',
    role,
    blocks: [{ type: 'text', text }]
  })
  const instruction = message(guided)
  const item = (
    sequence: number,
    itemId: string,
    body: AgentJournalRenderItem['body']
  ): AgentJournalRenderItem => ({ sequence, itemId, body, revision: 1, observedAt: sequence })
  const normal = [
    item(1, 'request', message('Fix the clock.')),
    item(2, 'reply', message('Checking.', 'assistant'))
  ]
  const retry = [
    item(3, 'orca:first', instruction),
    item(4, 'orca:start-failure%3Afirst', { kind: 'status', text: 'Start failed.' }),
    item(5, 'orca:restart-continuation%3As%3A5', {
      kind: 'status',
      tone: 'error',
      text: "Orca couldn't continue this chat after the restart. Send a message to continue it."
    }),
    item(6, 'orca:second', instruction),
    item(7, 'orca:restart-continuation%3As%3A7', {
      kind: 'status',
      tone: 'notice',
      text: 'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.'
    })
  ]
  const common = { fence: 1, payloadFingerprint: 'same', providerItemId: null, reason: null }
  for (const restarted of [false, true]) {
    const submissions: AgentJournalSubmission[] = restarted
      ? [
          {
            ...common,
            clientMessageId: 'first',
            dispatchState: 'rejected',
            submittedAt: 3,
            resolvedAt: 4
          },
          {
            ...common,
            clientMessageId: 'second',
            dispatchState: 'accepted',
            submittedAt: 6,
            resolvedAt: 7
          }
        ]
      : []
    const items = restarted ? [...normal, ...retry] : normal
    const recovery = restarted
      ? "[user] Fix the clock.\n\n[assistant] Checking.\n\n[system] Orca couldn't continue this chat after the restart. Send a message to continue it.\n\n[user] Orca restarted. Resume the original unfinished user task with existing commitments and authorization. Check what's completed or still running before repeating actions. Recover needed interrupted work, re-ask only necessary unanswered questions, and continue until done or genuinely blocked.\n\nYour question to the user was still waiting for an answer when Orca stopped. A tool result saying the user doesn't want to proceed came from that shutdown, not from the user. Treat the question as unanswered and ask it again if you still need the answer.\n\n[system] Orca asked this agent to continue after a restart. Your own prompt was not re-sent."
      : '[user] Fix the clock.\n\n[assistant] Checking.'
    const provider = restarted
      ? "[user] Fix the clock.\n\n[assistant] Checking.\n\n[user] Orca restarted. Resume the original unfinished user task with existing commitments and authorization. Check what's completed or still running before repeating actions. Recover needed interrupted work, re-ask only necessary unanswered questions, and continue until done or genuinely blocked.\n\nYour question to the user was still waiting for an answer when Orca stopped. A tool result saying the user doesn't want to proceed came from that shutdown, not from the user. Treat the question as unanswered and ask it again if you still need the answer."
      : '[user] Fix the clock.\n\n[assistant] Checking.'

    function checkHandoff(input: AgentJournalRenderItem[]) {
      for (const includeStatus of [true, false]) {
        const source = includeStatus ? input : input.filter((row) => row.body.kind !== 'status')
        const messages = projectStructuredAgentSessionMessages(
          source,
          [],
          submissions,
          projectSavedChatContextItems
        )
        expect(Buffer.from(buildAgentSessionHandoffContext(messages), 'utf8')).toEqual(
          Buffer.from(includeStatus ? recovery : provider, 'utf8')
        )
      }
    }
    const optimistic = restarted
      ? [{ clientMessageId: 'first', body: instruction, queuedAt: 3 }]
      : []
    checkHandoff(items)
    const fresh: AgentJournalRenderItem[] = JSON.parse(JSON.stringify(items))
    for (const input of [items, fresh]) {
      const rows = projectStructuredAgentSessionMessages(
        input,
        optimistic,
        submissions,
        display.messages,
        display.messageFor
      )
      expect(rows.slice(0, 2)).toEqual(projectSavedChatContextItems(normal))
      expect(
        rows
          .slice(2)
          .map(({ id, role, blocks, unsent, deliveryState }) => [
            id,
            role,
            blocks,
            unsent,
            deliveryState
          ])
      ).toEqual(
        restarted
          ? [
              [
                'orca:restart-continuation-row%3Aorca%3Afirst',
                'system',
                [asked],
                undefined,
                undefined
              ]
            ]
          : []
      )
      checkHandoff(input)
    }
  }
  const human = item(8, 'orca:human', message('Please check the logs.'))
  const failed = item(9, 'orca:start-failure%3Ahuman', {
    kind: 'status',
    tone: 'error',
    text: 'Could not start the agent.'
  })
  const prefix = [...normal, ...retry.slice(3), human]
  const submissions: AgentJournalSubmission[] = [
    {
      ...common,
      clientMessageId: 'second',
      dispatchState: 'accepted',
      submittedAt: 6,
      resolvedAt: 7
    },
    {
      ...common,
      payloadFingerprint: 'human',
      clientMessageId: 'human',
      dispatchState: 'rejected',
      submittedAt: 8,
      resolvedAt: 9
    }
  ]
  const optimistic: never[] = []
  const build = (input: AgentJournalRenderItem[]) =>
    projectStructuredAgentSessionMessages(
      input,
      optimistic,
      submissions,
      display.messages,
      display.messageFor
    )
  const suffix = (rows: ReturnType<typeof build>) =>
    rows.slice(2).map(({ id, blocks, unsent }) => [id, blocks, unsent])
  const expected = [
    ['orca:restart-continuation-row%3Aorca%3Asecond', [asked], undefined],
    ['orca:human', [{ type: 'text', text: 'Please check the logs.' }], true]
  ]
  const pasted =
    "Orca restarted, which stopped what you were doing: a reply in progress, any subagents or background commands you had running, and any request waiting on the user. Before continuing, check what finished before the restart and don't repeat it. Restart anything still needed, ask again for anything still waiting on the user, then carry on.\n\nWhy did I get this message?"
  for (const text of [pasted, `${guided}\n\nWhy did I get this message?`]) {
    const sent = item(8, 'orca:paste', message(text))
    expect(build([...normal, sent]).at(-1)).toMatchObject({
      id: sent.itemId,
      role: 'user',
      blocks: [{ type: 'text', text }]
    })
    expect(suffix(build([...normal, item(8, human.itemId, message(text))]))).toEqual([
      [human.itemId, [{ type: 'text', text }], true]
    ])
  }
  const complete = build([...prefix, failed])
  expect(suffix(complete)).toEqual([
    ...expected,
    [
      failed.itemId,
      [{ type: 'text', tone: 'error', text: 'Could not start the agent.' }],
      undefined
    ]
  ])
  const stream = createStructuredAgentSessionMessageProjection(display.messages, display.messageFor)
  stream(prefix, optimistic, submissions)
  expect(stream([...prefix, failed], optimistic, submissions)).toEqual(complete)
  const third = item(10, 'orca:third', instruction)
  const refusal = item(11, 'orca:restart-continuation%3As%3A11', retry[2]!.body)
  expect(suffix(build([...prefix, third, refusal]))).toEqual([
    ...expected,
    ['orca:restart-continuation-row%3Aorca%3Athird', [refused], undefined]
  ])

  const start = item(12, 'orca:start-failure%3Anew', {
    kind: 'status',
    tone: 'error',
    ...agentSessionFailureWords({ kind: 'startFailed' }, { surface: 'row' })
  })
  const accepted = retry[3]!
  const success = retry[4]!
  const attach = [start.itemId, projectStructuredItemToNativeChat(start)?.blocks, undefined]
  const firstFailure = item(9, 'orca:start-failure%3Arestart', start.body)
  for (const outcome of [[firstFailure, refusal], [firstFailure], [refusal]]) {
    const before = [...normal, accepted, ...outcome]
    const prior = stream(before, optimistic, submissions)
    const after = [...before, start]
    const fresh = build(after)
    expect(suffix(fresh)).toEqual([
      [
        expected[0]![0],
        [
          outcome[0] === firstFailure
            ? {
                ...refused,
                failure: { kind: 'startFailed' },
                restartFailureId: firstFailure.itemId
              }
            : refused
        ],
        undefined
      ],
      attach
    ])
    const appended = stream(after, optimistic, submissions)
    expect(appended).toEqual(fresh)
    expect(appended[2]).toBe(prior[2])
  }
  const disconnected = {
    type: 'text',
    tone: 'error' as const,
    text: "Orca couldn't reconnect this chat after the restart, so it didn't ask the agent to continue."
  }
  const offline = item(11, refusal.itemId, {
    kind: 'status',
    tone: disconnected.tone,
    text: disconnected.text
  })
  const ownership = {
    kind: 'restartFailed',
    refusal: { code: 'agent_session_ownership_unknown' }
  } as const
  for (const failure of [ownership, { kind: 'notSignedIn', account: 'managed' } as const]) {
    const cause = item(9, firstFailure.itemId, {
      kind: 'status',
      tone: 'error',
      ...agentSessionFailureWords(failure, { surface: 'row' })
    })
    expect(build([...normal, accepted, cause, offline]).at(-1)?.blocks).toEqual([
      failure === ownership
        ? { ...disconnected, failure, restartFailureId: cause.itemId }
        : disconnected
    ])
  }
  const untoned = item(7, success.itemId, { kind: 'status', text: 'Continued.' })
  for (const proof of [success, untoned, item(8, 'answer', message('Resumed.', 'assistant'))]) {
    expect(suffix(build([...normal, accepted, proof, start])).at(-1)).toEqual(attach)
  }
  for (const attempt of [[accepted], [accepted, success, third]]) {
    const rows = build([...normal, ...attempt, start])
    expect(suffix(rows)).toEqual([
      [
        expected[0]![0],
        [{ ...refused, failure: { kind: 'startFailed' }, restartFailureId: start.itemId }],
        undefined
      ]
    ])
  }
})
