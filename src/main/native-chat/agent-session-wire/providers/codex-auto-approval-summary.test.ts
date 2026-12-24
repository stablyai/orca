import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { codexNonMessageIdentity } from '../../../../shared/agent-session/journal/codex-non-message-identity'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readCodexAutoApprovalFrame } from '../../../../shared/agent-session/requests/approvals/codex-auto-review-approval'
import { createStructuredAgentSessionMessageProjection } from '../../../../shared/agent-session/view/structured-agent-session-message-stream'
import {
  isToolCallBlock,
  type NativeChatMessage
} from '../../../../shared/native-chat/native-chat-types'
import { createStructuredQuestionProjection } from '../../../../shared/native-chat/transcript/messages/structured-agent-question-projection'
import { nativeChatNoticeLook } from '../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { nativeChatToolRunHeader } from '../../../../shared/native-chat/tools/native-chat-tool-run-header'
import { nativeChatCodexApprovals } from '../../../../shared/native-chat/tools/native-chat-codex-approvals'
import { createCodexJournalTranslator } from '../../../codex/structured/journal/codex-structured-journal-translation'
import { MAX_CODEX_GENERIC_ROWS_PER_TURN } from '../../../codex/structured/journal/codex-structured-journal-limits'
import {
  openStopJournal,
  target
} from '../../agent-session-journal/journal-stop-writer.test-fixture'
import { unhandledProviderFrameJournalItem } from './unhandled-provider-frame'

const threadId = 'thread'
const turnId = 'turn'
const callId = 'command'
const reviewCompleted = 'item/autoApprovalReview/completed'
const completed = `notification:${reviewCompleted}`
const warning = 'notification:guardianWarning'

function item(
  itemId: string,
  sequence: number,
  body: AgentJournalRenderItem['body'],
  turnItemId = turnId
): AgentJournalRenderItem {
  return {
    itemId,
    sequence,
    body,
    revision: 1,
    observedAt: sequence,
    turnScope: { kind: 'turn', turnItemId }
  }
}

function command(sequence: number, scope = turnId, state: 'running' | 'completed' = 'running') {
  return item(
    agentJournalItemKey(codexNonMessageIdentity(threadId, scope, callId)),
    sequence,
    {
      kind: 'tool-call',
      name: 'shell',
      input: { command: 'git status' },
      callId,
      state
    },
    scope
  )
}

function notice(kind: string, sequence: number, params: unknown) {
  const translated = unhandledProviderFrameJournalItem('codex', kind, params)
  if (!translated) {
    throw new Error(`Missing frame ${kind}`)
  }
  return item(`notice-${sequence}`, sequence, translated.body)
}

const approvalParams = {
  threadId,
  turnId,
  targetItemId: callId,
  reviewId: 'review',
  review: {
    status: 'approved',
    riskLevel: 'low',
    userAuthorization: 'high',
    rationale: 'Read-only check.'
  },
  action: { type: 'command', command: 'git status' }
}

function approved(sequence: number) {
  return notice(completed, sequence, approvalParams)
}

function expectApproved(rows: readonly NativeChatMessage[]) {
  expect(rows).toHaveLength(1)
  const blocks = rows[0]!.blocks
  expect(nativeChatToolRunHeader(blocks, { activeTurnIsWorking: true }).autoApprovedCallCount).toBe(
    1
  )
  expect(nativeChatCodexApprovals(blocks.find(isToolCallBlock))).toEqual([
    {
      reviewId: 'review',
      riskLevel: 'low',
      userAuthorization: 'high',
      rationale: 'Read-only check.'
    }
  ])
}

it('hydrates the same live command summary when a successful review arrives before or after its command', () => {
  const transcript = createStructuredQuestionProjection()
  const rendered = transcript.stream()
  const projectMessages = createStructuredAgentSessionMessageProjection(transcript.messages)
  const optimistic: [] = []
  const submissions: [] = []
  const first = [approved(1)]
  const reviewFirst = [...first, command(2), approved(3)]
  expect(rendered(first)).toMatchObject({ messages: [] })
  expect(projectMessages(first, optimistic, submissions)).toEqual([])
  const resumed = first.concat(command(2))
  expectApproved(rendered(resumed).messages)
  expectApproved(projectMessages(resumed, optimistic, submissions))
  expectApproved(rendered(reviewFirst).messages)
  expectApproved(projectMessages(reviewFirst, optimistic, submissions))

  const tool = command(1)
  const last = [tool]
  expect(
    nativeChatCodexApprovals(
      projectMessages(last, optimistic, submissions)[0]?.blocks.find(isToolCallBlock)
    )
  ).toBeUndefined()
  expect(rendered(last).messages).toHaveLength(1)
  expectApproved(rendered([...last, approved(2)]).messages)
  expectApproved(projectMessages([...last, approved(2)], optimistic, submissions))
  expectApproved(
    projectMessages(
      [{ ...command(1, turnId, 'completed'), revision: 2 }, approved(2)],
      optimistic,
      submissions
    )
  )
})

it('keeps warnings and actionable denials visible and never credits a reused tool ID in another turn', () => {
  const transcript = createStructuredQuestionProjection()
  const denial = notice(completed, 4, {
    threadId,
    turnId,
    targetItemId: callId,
    reviewId: 'denial',
    review: { status: 'denied', rationale: 'Outside the request.' },
    action: { type: 'command', command: 'git status' }
  })
  const rows = transcript.messages([
    approved(1),
    notice(warning, 2, {
      message: 'Automatic approval review approved (risk: low): Read-only check.'
    }),
    notice(warning, 3, { message: 'Could not verify the action.' }),
    denial,
    command(5, 'another-turn')
  ])
  expect(rows.map((row) => row.id)).toEqual([
    'notice-3',
    'notice-4',
    command(5, 'another-turn').itemId
  ])
  const warningBlock = rows[0]?.blocks[0]
  const denialBlock = rows[1]?.blocks[0]
  expect(warningBlock?.type === 'text' && nativeChatNoticeLook(warningBlock)).toMatchObject({
    kind: 'settled-permission',
    decision: 'safety-review'
  })
  expect(denialBlock?.type === 'text' && nativeChatNoticeLook(denialBlock)).toMatchObject({
    kind: 'auto-review-denied',
    denial: { event: { id: 'denial' } }
  })
  expect(nativeChatCodexApprovals(rows[2]?.blocks.find(isToolCallBlock))).toBeUndefined()
})

it('routes approvals through the live journal after the visible notice budget fills', () => {
  const rows = new Map<string, AgentJournalRenderItem>()
  const journal = createCodexJournalTranslator({
    sessionId: 'session',
    primaryThreadId: () => threadId,
    sink: {
      appendItem: (identity, body, scope) => {
        const key = agentJournalItemKey(identity)
        const row = item(key, rows.size + 1, body)
        if (scope?.turnScope) {
          row.turnScope = scope.turnScope
        }
        rows.set(key, row)
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  const send = (method: string, params: Record<string, unknown>) =>
    journal.handle({ type: 'notification', sessionId: 'session', threadId, method, params })
  send('turn/started', { threadId, turn: { id: turnId } })
  for (let index = 0; index < MAX_CODEX_GENERIC_ROWS_PER_TURN; index++) {
    send('warning', { threadId, turnId, message: `Warning ${index}` })
  }
  send('guardianWarning', {
    threadId,
    turnId,
    message: 'Automatic approval review approved (risk: low): Read-only check.'
  })
  send(reviewCompleted, approvalParams)
  send('item/started', {
    threadId,
    turnId,
    item: { type: 'commandExecution', id: callId, command: 'git status', status: 'inProgress' }
  })
  journal.flush()

  const items = [...rows.values()]
  expect(items.some(({ body }) => body.kind === 'status' && body.text.includes('not shown'))).toBe(
    false
  )
  expectApproved(
    createStructuredQuestionProjection()
      .messages(items)
      .filter((message) => message.blocks.some(isToolCallBlock))
  )
})

it('writes a successful review once when duplicate completions cross a reconnect', () => {
  const journal = openStopJournal({ deferred: true })
  try {
    const receive = (acquisitionId: string) => {
      const translator = createCodexJournalTranslator({
        acquisitionId,
        sessionId: target.sessionId,
        primaryThreadId: () => threadId,
        sink: journal.sink
      })
      return (method: string, params: Record<string, unknown>) =>
        translator.handle({
          type: 'notification',
          sessionId: target.sessionId,
          threadId,
          method,
          params
        })
    }

    const first = receive('first')
    first('turn/started', { threadId, turn: { id: turnId } })
    journal.reject(true)
    expect(first(reviewCompleted, approvalParams)).toEqual({
      accepted: false,
      reason: 'backpressure'
    })
    journal.reject(false)
    first(reviewCompleted, approvalParams)
    first(reviewCompleted, approvalParams)
    journal.drain()

    const reconnected = receive('reconnected')
    reconnected(reviewCompleted, approvalParams)
    reconnected(reviewCompleted, { ...approvalParams, reviewId: 'another-review' })
    const warningParams = { threadId, turnId, message: 'A provider warning.' }
    reconnected('warning', warningParams)
    reconnected('warning', warningParams)
    journal.drain()

    const items = journal.items()
    const turn = items.find(({ body }) => body.kind === 'turn')
    expect(turn).toBeDefined()
    const approvals = items.flatMap(({ body, revision, turnScope }) => {
      const approval = body.kind === 'status' && readCodexAutoApprovalFrame(body.providerFrame)
      return approval ? [{ reviewId: approval.reviewId, revision, turnScope }] : []
    })
    const scope = { kind: 'turn', turnItemId: turn!.itemId }
    expect(approvals).toEqual([
      { reviewId: 'review', revision: 1, turnScope: scope },
      { reviewId: 'another-review', revision: 1, turnScope: scope }
    ])
    expect(
      items.filter(({ body }) => body.kind === 'status' && body.text === warningParams.message)
    ).toHaveLength(2)
  } finally {
    journal.close()
  }
})

it('keeps approval details matchable when the provider sends a very long command', () => {
  const rows = createStructuredQuestionProjection().messages([
    notice(completed, 1, {
      ...approvalParams,
      action: { type: 'command', command: `echo ${'x'.repeat(600_000)}` }
    }),
    command(2)
  ])
  expectApproved(rows)
})

it.each([null, undefined])(
  'discards an approval with targetItemId %s before journaling',
  (targetItemId) => {
    const translated = unhandledProviderFrameJournalItem('codex', completed, {
      ...approvalParams,
      targetItemId,
      action: { type: 'command', command: `echo ${'x'.repeat(600_000)}` }
    })
    expect(translated?.body.kind).toBeUndefined()
  }
)

it('leaves historical approval prose out of the command summary', () => {
  const rows = createStructuredQuestionProjection().messages([
    notice(warning, 1, {
      message: 'Automatic approval review approved (risk: low): Read-only check.'
    }),
    command(2)
  ])
  expect(rows.map((row) => row.id)).toEqual([command(2).itemId])
  expect(nativeChatCodexApprovals(rows[0]?.blocks.find(isToolCallBlock))).toBeUndefined()
})

it('matches command IDs from restored Codex history', () => {
  const restored = {
    ...command(2),
    itemId: agentJournalItemKey(codexNonMessageIdentity(threadId, turnId, callId, true))
  }
  expectApproved(createStructuredQuestionProjection().messages([approved(1), restored]))
})
