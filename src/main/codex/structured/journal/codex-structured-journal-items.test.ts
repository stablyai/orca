import { expect, it } from 'vitest'
import { MAX_CONTEXT_MODEL_ID_CHARS } from '../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import type {
  AgentJournalRowAttribution,
  AgentJournalStatusItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionStatusBlock } from '../../../../shared/agent-session/view/structured-agent-session-status-block'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '../../../../shared/native-chat/transcript/folding/native-chat-turn-fold'
import { nativeChatNoticeLook } from '../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { CODEX_JOURNAL_ADMITTED } from './codex-structured-journal-contracts'
import { MAX_CODEX_GENERIC_ROWS_PER_TURN } from './codex-structured-journal-limits'
import { createCodexJournalTranslator } from './codex-structured-journal-translation'
import { CodexTurnFailures } from './codex-turn-failures'
import { codexAcquisitionNotificationHandler } from '../acquisition/codex-structured-acquisition-notification'
import { CodexAcquisitionWindow } from '../acquisition/codex-structured-acquisition-window'
import { createCodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import {
  editFollowOrder,
  withLiveConfirmedEdits
} from '../../../native-chat/agent-session-wire/journal-ingress/live-confirmed-edits'

it('keeps a reply whose item id a provider reuses in a later turn as its own row', () => {
  const rows = new Map<string, unknown>()
  const translator = createCodexJournalTranslator({
    sink: {
      appendItem: (identity, body) => rows.set(agentJournalItemKey(identity), body),
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  const send = (method: string, params: Record<string, unknown>): void => {
    translator.handle({ type: 'notification', sessionId: 's', threadId: 't', method, params })
  }
  for (const [turnId, text] of [
    ['turn-a', 'first answer'],
    ['turn-b', 'second answer']
  ]) {
    const item = { type: 'agentMessage', id: 'msg_0', text: '' }
    const user = { type: 'userMessage', id: `user-${turnId}`, content: [] }
    send('turn/started', { threadId: 't', turn: { id: turnId } })
    send('item/completed', { threadId: 't', turnId, item: user })
    send('item/started', { threadId: 't', turnId, item })
    send('item/agentMessage/delta', { threadId: 't', turnId, itemId: 'msg_0', delta: text })
    send('item/completed', { threadId: 't', turnId, item: { ...item, text } })
    send('turn/completed', { threadId: 't', turn: { id: turnId, status: 'completed' } })
  }
  translator.flush()

  const bodyJson = (key: string): string | undefined => JSON.stringify(rows.get(key))
  // Ordinal 1 follows the user echo, matching how history import numbers each turn.
  expect([...rows.keys()]).toEqual(['codex:t:turn-a:1', 'codex:t:turn-b:1'])
  expect(bodyJson('codex:t:turn-a:1')).toContain('first answer')
  expect(bodyJson('codex:t:turn-b:1')).toContain('second answer')
})

it('marks a confirmed primary edit once and excludes replay and child-thread edits', () => {
  const receipts: (number | undefined)[] = []
  let sequence = 0
  const translator = createCodexJournalTranslator({
    sessionId: 'edit-follow-session',
    localClock: true,
    primaryThreadId: () => 'primary',
    sink: {
      appendItem: (identity, body, options, onCommitted) => {
        if (body.kind === 'diff') {
          const item = {
            itemId: agentJournalItemKey(identity),
            body,
            sequence: ++sequence,
            revision: sequence,
            observedAt: 1234,
            agentId: options.agentId
          }
          onCommitted?.(item, 'edit-epoch')
          expect(item).not.toHaveProperty('editFollowReceipt')
          receipts.push(
            withLiveConfirmedEdits('edit-follow-session', 'edit-epoch', [item])[0]
              ?.editFollowReceipt?.completedAt
          )
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  const edit = (threadId: string, id: string, sequence: number) => {
    const item = {
      id,
      type: 'fileChange',
      changes: [
        { path: '/fixture/demo.txt', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }
      ]
    }
    const receive = codexAcquisitionNotificationHandler({
      acquisition: new CodexAcquisitionWindow(),
      sessionId: 'edit-follow-session',
      dispatchEchoes: createCodexDispatchEchoes(),
      primaryThreadId: () => 'primary',
      now: () => 1234,
      notificationRetries: {
        handle: (sessionId, method, params, observedAt) =>
          translator.handle({
            type: 'notification',
            sessionId,
            threadId,
            method,
            params,
            observedAt,
            dispatchSequenceAtReceipt: sequence
          })
      },
      deliver: (_acquisition, sessionId, deliver) => {
        const barrier = editFollowOrder()
        deliver()
        expect(editFollowOrder(sessionId)).toBeLessThanOrEqual(barrier)
      }
    })
    const notify = (method: string, status: string) =>
      receive(method, { threadId, turnId: 'turn', item: { ...item, status } })
    notify('item/started', 'inProgress')
    notify('item/completed', 'completed')
    notify('item/completed', 'completed')
  }
  edit('primary', 'live', 1)
  edit('primary', 'replay', -1)
  edit('child', 'helper', 1)
  expect(receipts.filter((at) => at !== undefined)).toEqual([1234])
})

it('journals Codex throttles as provider unavailability and quota errors as usage limits', () => {
  const rows: AgentJournalStatusItem[] = []
  const failures = new CodexTurnFailures({
    activeTurn: () => null,
    append: (_threadId, _payload, frame) => {
      rows.push(frame.body)
      return CODEX_JOURNAL_ADMITTED
    }
  })
  failures.observe('notification:account/rateLimits/updated', {
    rateLimits: {
      limitId: 'codex',
      secondary: { usedPercent: 78, windowDurationMins: 10080, resetsAt: null }
    }
  })

  const errors = [
    {
      message: 'exceeded retry limit, last status: 429 Too Many Requests',
      codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } }
    },
    { message: 'Slow down', codexErrorInfo: 'rateLimitExceeded' },
    { message: 'You’ve hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' }
  ]
  const threadId = 'thread'
  for (const [index, error] of errors.entries()) {
    const payload = {
      threadId,
      turnId: `turn-${index}`,
      willRetry: false,
      error: { ...error, additionalDetails: null }
    }
    failures.appendTerminal('notification:error', payload, payload, threadId)
  }

  expect(rows.map((row) => row.failure?.kind)).toEqual([
    'providerUnavailable',
    'providerUnavailable',
    'usageLimitReached'
  ])
})

it('journals a Codex model switch in its turn, recognizes it as a notice, and keeps it unfolded', () => {
  const rows: { body: AgentJournalStatusItem; attribution?: AgentJournalRowAttribution }[] = []
  const statusTexts: string[] = []
  const translator = createCodexJournalTranslator({
    sessionId: 'session',
    primaryThreadId: () => 'thread',
    sink: {
      appendItem: (_identity, body, options) => {
        if (body.kind !== 'status') {
          return
        }
        statusTexts.push(body.text)
        if (body.providerFrame?.kind === 'notification:model/rerouted') {
          rows.push({ body, attribution: options })
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  translator.handle({
    type: 'notification',
    sessionId: 'session',
    threadId: 'thread',
    method: 'turn/started',
    params: { threadId: 'thread', turn: { id: 'turn-1' } }
  })
  // Fill the per-turn generic row counter first so reroute notices prove they bypass the cap.
  for (let index = 0; index < MAX_CODEX_GENERIC_ROWS_PER_TURN; index += 1) {
    translator.handle({
      type: 'notification',
      sessionId: 'session',
      threadId: 'thread',
      method: 'warning',
      params: { threadId: 'thread', turnId: 'turn-1', message: `Warning ${index + 1}` }
    })
  }
  for (const params of [
    {
      threadId: 'thread',
      turnId: 'turn-1',
      fromModel: 'gpt-6.2-astra',
      toModel: 'gpt-6.2-sol',
      reason: 'highRiskCyberActivity'
    },
    {
      threadId: 'thread',
      turnId: 'turn-1',
      fromModel: 'gpt-6.2-astra',
      toModel: '',
      reason: 'highRiskCyberActivity'
    },
    {
      threadId: 'thread',
      turnId: 'turn-1',
      fromModel: 'gpt-6.2-astra',
      toModel: 'gpt-6.2-astra',
      reason: 'highRiskCyberActivity'
    },
    {
      threadId: 'thread',
      turnId: 'turn-1',
      fromModel: 'gpt-6.2-astra',
      toModel: 'x'.repeat(MAX_CONTEXT_MODEL_ID_CHARS + 1),
      reason: 'highRiskCyberActivity'
    }
  ]) {
    translator.handle({
      type: 'notification',
      sessionId: 'session',
      threadId: 'thread',
      method: 'model/rerouted',
      params
    })
  }
  translator.handle({
    type: 'notification',
    sessionId: 'session',
    threadId: 'thread',
    method: 'custom/fallback',
    params: { threadId: 'thread', turnId: 'turn-1', message: 'Fallback notice' }
  })
  translator.flush()

  expect(rows).toHaveLength(1)
  expect(statusTexts).not.toContain('Fallback notice')
  expect(statusTexts).toContain('1 more provider notification not shown for this turn')
  const [{ body, attribution }] = rows
  expect(body).toEqual(
    expect.objectContaining({
      text: 'Codex switched models: GPT 6.2 Astra → GPT 6.2 Sol.',
      tone: 'notice',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
    })
  )
  expect(attribution?.turnScope).toEqual({
    kind: 'turn',
    turnItemId: 'legacy:codex:session:turn-lifecycle%3Aturn-1'
  })

  const block = structuredAgentSessionStatusBlock(body, attribution?.turnScope)
  expect(nativeChatNoticeLook(block)).toEqual({
    kind: 'model-fallback',
    provider: 'codex',
    from: 'gpt-6.2-astra',
    to: 'gpt-6.2-sol'
  })

  const fold = nativeChatTurnFold({
    rows: [
      nativeChatTurnFoldRow(
        {
          id: 'u1',
          role: 'user',
          blocks: [{ type: 'text', text: 'check this' }],
          timestamp: null,
          source: 'transcript'
        },
        'turn-1',
        undefined
      ),
      nativeChatTurnFoldRow(
        { id: 's1', role: 'system', blocks: [block], timestamp: null, source: 'transcript' },
        'turn-1',
        undefined
      ),
      nativeChatTurnFoldRow(
        {
          id: 'a1',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Done.' }],
          timestamp: null,
          source: 'transcript'
        },
        'turn-1',
        undefined
      )
    ],
    settledTurnKeys: new Set(['turn-1']),
    expandedTurnKeys: new Set()
  })
  expect(fold.foldedRows.has(1)).toBe(false)
})
