import { expect, it, onTestFinished } from 'vitest'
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
import { MAX_CODEX_TURN_ORDINAL_ENTRIES } from './codex-turn-ordinals'

function openStreamedAnswer(threads = ['t'], userEcho = true) {
  const rows = new Map<string, string>()
  let retrying = false
  const translator = createCodexJournalTranslator({
    primaryThreadId: () => threads[0],
    sink: {
      setActivity(activity) {
        retrying = Boolean(activity?.retry)
      },
      appendItem(identity, body) {
        if (body.kind === 'message' && body.blocks[0]?.type === 'text') {
          rows.set(agentJournalItemKey(identity), body.blocks[0].text)
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  onTestFinished(() => translator.dispose())
  const send = (method: string, params: Record<string, unknown>) => {
    for (const threadId of threads) {
      expect(
        translator.handle({ type: 'notification', sessionId: 's', threadId, method, params })
      ).toEqual(CODEX_JOURNAL_ADMITTED)
      translator.flush()
    }
  }
  const turnId = 'turn'
  const message = { type: 'agentMessage', phase: 'final_answer', text: '' }
  const original = { ...message, id: 'stream' }
  const final = { ...message, id: 'final' }
  send('turn/started', { turn: { id: turnId } })
  if (userEcho) {
    send('item/completed', { turnId, item: { type: 'userMessage', id: 'user', content: [] } })
  }
  send('item/started', { turnId, item: original })
  send('item/agentMessage/delta', { turnId, itemId: original.id, delta: 'an' })
  send('item/agentMessage/delta', { turnId, itemId: original.id, delta: 'swer' })
  const finish = (text: string) => {
    const item = { ...final, text }
    send('item/completed', { turnId, item })
    send('thread/tokenUsage/updated', { turnId })
    send('thread/status/changed', { status: { type: 'idle' } })
    send('turn/completed', { turn: { id: turnId, status: 'completed', items: [item] } })
  }
  return { rows, send, turnId, original, final, finish, retrying: () => retrying }
}

it('keeps the original row throughout a final answer replay under a new id', () => {
  const { rows, send, turnId, final, finish } = openStreamedAnswer()
  send('item/started', { turnId, item: final })
  send('item/agentMessage/delta', { turnId, itemId: final.id, delta: 'answer' })
  expect([...rows]).toEqual([['codex:t:turn:1', 'answer']])
  finish('answer')
  expect([...rows]).toEqual([['codex:t:turn:1', 'answer']])
})

it('clears retry activity when replayed deltas arrive without a new start', () => {
  const { rows, send, turnId, final, finish, retrying } = openStreamedAnswer()
  send('error', { turnId, willRetry: true, error: { message: 'Reconnecting... 1/5' } })
  expect(retrying()).toBe(true)
  send('item/agentMessage/delta', { turnId, itemId: final.id, delta: 'ans' })
  expect(retrying()).toBe(false)
  send('item/agentMessage/delta', { turnId, itemId: final.id, delta: 'wer' })
  expect([...rows]).toEqual([['codex:t:turn:1', 'answer']])
  finish('answer')
  expect([...rows]).toEqual([['codex:t:turn:1', 'answer']])
})

it('keeps the completed answer if the original stream finishes independently after the turn', () => {
  const { rows, send, turnId, original, final, finish } = openStreamedAnswer()
  finish('answer')
  expect([...rows]).toEqual([['codex:t:turn:1', 'answer']])
  send('turn/started', { turn: { id: 'next' } })
  send('item/completed', { turnId: 'next', item: { type: 'userMessage', id: 'user', content: [] } })
  send('item/completed', { turnId: 'next', item: { ...final, text: 'new answer' } })
  send('turn/completed', { turn: { id: 'next', status: 'completed' } })
  send('item/completed', { turnId, item: { ...original, text: 'late answer' } })
  send('item/completed', { turnId, item: { ...final, text: 'answer' } })
  expect([...rows]).toEqual([
    ['codex:t:turn:1', 'answer'],
    ['codex:t:next:1', 'new answer'],
    ['codex:t:turn:2', 'late answer']
  ])
})

it('protects a transferred first row after ordinary turn ordinals expire', () => {
  const { rows, send, turnId, original, final, finish } = openStreamedAnswer(['t'], false)
  finish('answer')
  expect([...rows]).toEqual([['codex:t:turn:0', 'answer']])
  for (let i = 0; i <= MAX_CODEX_TURN_ORDINAL_ENTRIES; i++) {
    const id = `other-${i}`
    send('turn/started', { turn: { id } })
    send('item/completed', { turnId: id, item: { type: 'userMessage', id, content: [] } })
    send('item/completed', { turnId: id, item: { ...final, id: `answer-${i}`, text: 'other' } })
    send('turn/completed', { turn: { id, status: 'completed' } })
  }
  send('item/completed', { turnId, item: { ...original, text: 'late answer' } })
  expect(rows.get('codex:t:turn:0')).toBe('answer')
  send('item/completed', { turnId, item: { ...final, text: 'answer' } })
  expect([...rows].filter(([key]) => key.startsWith('codex:t:turn:'))).toEqual([
    ['codex:t:turn:0', 'answer'],
    ['codex:t:turn:1', 'late answer']
  ])
})

it('keeps overlapping replays in parent and child threads independent', () => {
  const { rows, send, turnId, final, finish } = openStreamedAnswer(['parent', 'child'])
  send('item/started', { turnId, item: final })
  send('item/agentMessage/delta', { turnId, itemId: final.id, delta: 'answer' })
  finish('answer')
  expect([...rows]).toEqual([
    ['codex:parent:turn:1', 'answer'],
    ['codex:child:turn:1', 'answer']
  ])
})

it('restores the held prefix when a second answer diverges before completion', () => {
  const { rows, send, turnId, final, finish } = openStreamedAnswer()
  send('item/started', { turnId, item: final })
  send('item/agentMessage/delta', { turnId, itemId: final.id, delta: 'an' })
  expect([...rows]).toEqual([['codex:t:turn:1', 'answer']])
  send('item/agentMessage/delta', { turnId, itemId: final.id, delta: 'other' })
  expect(rows.get('codex:t:turn:2')).toBe('another')
  finish('another')
  expect([...rows]).toEqual([
    ['codex:t:turn:1', 'answer'],
    ['codex:t:turn:2', 'another']
  ])
})

it('keeps independently completed identical answers even when the turn summary only lists the last', () => {
  const { rows, send, turnId, original, final, finish } = openStreamedAnswer()
  send('item/started', { turnId, item: final })
  send('item/agentMessage/delta', { turnId, itemId: final.id, delta: 'answer' })
  expect([...rows]).toEqual([['codex:t:turn:1', 'answer']])
  send('item/completed', { turnId, item: { ...original, text: 'answer' } })
  finish('answer')
  expect([...rows]).toEqual([
    ['codex:t:turn:1', 'answer'],
    ['codex:t:turn:2', 'answer']
  ])
})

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

function textTurnRecorder() {
  const rows = new Map<string, string>()
  const tombstones: string[] = []
  const translator = createCodexJournalTranslator({
    primaryThreadId: () => 't',
    sink: {
      appendItem: (identity, body) => rows.set(agentJournalItemKey(identity), JSON.stringify(body)),
      appendTombstone: (identity) => {
        tombstones.push(agentJournalItemKey(identity))
        rows.delete(agentJournalItemKey(identity))
      },
      publish: () => {}
    }
  })
  const send = (method: string, params: Record<string, unknown>) =>
    translator.handle({
      type: 'notification',
      sessionId: 's',
      threadId: 't',
      method,
      params: { threadId: 't', turnId: 'turn-1', ...params }
    })
  const message = (method: string, id: string, text = '', extra: Record<string, unknown> = {}) =>
    send(method, { item: { type: 'agentMessage', id, text, ...extra } })
  const delta = (itemId: string, text: string) =>
    send('item/agentMessage/delta', { itemId, delta: text })
  send('turn/started', { turn: { id: 'turn-1' } })
  send('item/completed', { item: { type: 'userMessage', id: 'user-1', content: [] } })
  const completeTurn = (status = 'completed') => {
    send('turn/completed', { turn: { id: 'turn-1', status } })
    translator.flush()
    return [...rows].filter(([key]) => key.startsWith('codex:'))
  }
  return { tombstones, translator, send, message, delta, completeTurn }
}

it('discards explicit-retry drafts once the next attempt streams, reusing their ordinal', () => {
  const retry = {
    willRetry: true,
    error: {
      message: 'Reconnecting... 1/5',
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }
    }
  }
  const rec = textTurnRecorder()
  rec.message('item/completed', 'commentary', 'Checking files.')
  rec.message('item/started', 'draft-1')
  rec.delta('draft-1', 'Partial persisted draft')
  rec.translator.flush()
  rec.send('error', retry)
  rec.message('item/started', 'draft-2')
  rec.delta('draft-2', 'Partial buffered draft')
  rec.send('error', retry)
  rec.message('item/started', 'final')
  rec.message('item/completed', 'final', 'Final answer')

  const rows = rec.completeTurn()
  expect(rows.map(([key]) => key)).toEqual(['codex:t:turn-1:1', 'codex:t:turn-1:2'])
  expect(rows[0]![1]).toContain('Checking files.')
  expect(rows[1]![1]).toContain('Final answer')
  expect(rows[1]![1]).not.toContain('Partial')
  expect(rec.tombstones).toEqual(['codex:t:turn-1:2', 'codex:t:turn-1:2'])

  const exhausted = textTurnRecorder()
  exhausted.message('item/started', 'draft')
  exhausted.delta('draft', 'Partial reply')
  exhausted.send('error', retry)
  const exhaustedRows = exhausted.completeTurn('failed')
  expect(exhausted.tombstones).toEqual([])
  expect(exhaustedRows.map(([key]) => key)).toEqual(['codex:t:turn-1:1'])
  expect(exhaustedRows[0]![1]).toContain('Partial reply')
})

it('discards a draft a silent retry supersedes, but never across a steer or for an async message', () => {
  for (const replacement of ['started', 'delta-only'] as const) {
    const rec = textTurnRecorder()
    rec.message('item/started', 'draft')
    rec.delta('draft', 'Abandoned draft')
    rec.translator.flush()
    if (replacement === 'started') {
      rec.message('item/started', 'retry')
    }
    rec.delta('retry', 'Replacement answer')
    rec.message('item/completed', 'retry', 'Replacement answer')

    const rows = rec.completeTurn()
    expect(rows.map(([key]) => key)).toEqual(['codex:t:turn-1:1'])
    expect(rows[0]![1]).toContain('Replacement answer')
    expect(rec.tombstones).toEqual(['codex:t:turn-1:1'])
  }

  const steered = textTurnRecorder()
  steered.message('item/started', 'cut')
  steered.delta('cut', 'Partial reply')
  steered.translator.flush()
  steered.send('item/started', { item: { type: 'userMessage', id: 'steer', content: [] } })
  steered.send('item/completed', { item: { type: 'userMessage', id: 'steer', content: [] } })
  steered.message('item/started', 'next')
  steered.message('item/completed', 'next', 'Steered answer')
  const steeredRows = steered.completeTurn()
  expect(steered.tombstones).toEqual([])
  expect(steeredRows.map(([key]) => key)).toEqual(['codex:t:turn-1:1', 'codex:t:turn-1:3'])
  expect(steeredRows[0]![1]).toContain('Partial reply')

  const rec = textTurnRecorder()
  rec.message('item/started', 'answer')
  rec.delta('answer', 'Model prefix')
  rec.translator.flush()
  rec.message('item/started', 'call-async', 'Async note', { delivery: 'async' })
  rec.message('item/completed', 'call-async', 'Async note', { delivery: 'async' })
  rec.delta('answer', ' and suffix')
  rec.translator.flush()

  expect(rec.tombstones).toEqual([])
  rec.message('item/completed', 'answer', 'Model prefix and suffix')
  expect(rec.completeTurn()).toEqual([
    ['codex:t:turn-1:1', expect.stringContaining('Model prefix and suffix')],
    ['codex:t:turn-1:2', expect.stringContaining('Async note')]
  ])
})
