import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentSessionSubscribeEvent } from '#shared/agent-session/agent-session-wire'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  createAgentSessionTextAppendReader,
  sendingTextAppends
} from '#shared/agent-session/view/live-read/agent-session-text-append'
import Database from '../../../sqlite/sync-database'
import { openJournalDomainDatabase } from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import { setJournalTextTailWrites } from '../../../native-chat/agent-session-journal/text-tail/journal-text-tail-writes'
import { createCodexProviderActivityReader } from '../../../native-chat/agent-session-wire/providers/provider-frame-activity'
import { createProviderTimelineAssembler } from '../../../native-chat/agent-session-timeline/provider-timeline-assembler'
import { readJournalDomainClientForms } from '../../../native-chat/agent-session-journal/items/journal-domain-item-presentation'
import {
  message,
  messageFixture,
  target
} from '../../../native-chat/agent-session-journal/writing/journal-sql-message.test-fixture'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { savedTurnTiming } from '../threads/codex-kept-turn-seeding'
import { createCodexJournalTranslator } from './codex-structured-journal-translation'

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

function turnRecorder(rows = new Map<string, string>()) {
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
  return { rows, tombstones, translator, send }
}

function textTurnRecorder() {
  const { rows, tombstones, translator, send } = turnRecorder()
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
  return { rows, tombstones, translator, send, message, delta, completeTurn }
}

it('preserves a refused opener across reattach without failing a refused steer', async () => {
  const { send, rows, translator } = turnRecorder()
  const run = { eventName: 'userPromptSubmit', status: 'blocked' }
  const end = (turnId: string) => ({ turnId, turn: { id: turnId, status: 'completed' } })
  send('turn/started', { turn: { id: 'turn-1' } })
  send('item/completed', { item: { type: 'userMessage', id: 'user-1', content: [] } })
  send('hook/completed', { run })
  send('turn/completed', end('turn-1'))
  send('turn/started', { turnId: 'turn-2', turn: { id: 'turn-2' } })
  send('hook/completed', { turnId: 'turn-2', run })
  translator.dispose()

  const saved = savedTurnTiming(
    { itemBody: async (key) => JSON.parse(rows.get(key) ?? 'null') },
    's',
    't'
  )
  const replay = turnRecorder(rows)
  replay.translator.seedKeptTurns('t', [
    { id: 'turn-2', running: false, ...(await saved('turn-2', true)) }
  ])
  replay.send('turn/completed', end('turn-2'))
  const turns = [...rows.values()]
    .map((row) => JSON.parse(row))
    .filter((body) => body.kind === 'turn')
  expect(turns).toMatchObject([
    { turnId: 'turn-1', outcome: 'success' },
    { turnId: 'turn-2', outcome: 'failure' }
  ])
})

it('keeps a terminal refusal distinct from the disconnect Codex retried', () => {
  const { send, rows } = textTurnRecorder()
  const message =
    'stream disconnected before completion: example-model refused this request (safety filter: cyber_policy)'
  send('error', {
    willRetry: true,
    error: {
      message: 'Reconnecting... 1/5',
      additionalDetails: message,
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }
    }
  })
  const error = { message, codexErrorInfo: 'other' }
  send('error', { error, willRetry: false })
  send('turn/completed', { turn: { id: 'turn-1', status: 'failed', error } })
  expect([...rows.values()].map((row) => JSON.parse(row).failure?.kind).filter(Boolean)).toEqual([
    'providerRetrying',
    'providerSafetyStopped'
  ])
})

it('keeps the running turn retrying while a finished turn still reports', () => {
  const shown: string[] = []
  const translator = createCodexJournalTranslator({
    primaryThreadId: () => 't',
    sink: {
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {},
      setActivity: (activity) =>
        shown.push(activity ? `${activity.turnId} ${activity.retry?.attempt ?? ''}` : 'cleared')
    }
  })
  const send = (method: string, turnId: string, params: Record<string, unknown> = {}) =>
    translator.handle({
      type: 'notification',
      sessionId: 's',
      threadId: 't',
      method,
      params: { threadId: 't', turnId, ...params }
    })
  const retry = (turnId: string, attempt: number) =>
    send('error', turnId, {
      willRetry: true,
      error: {
        message: `Reconnecting... ${attempt}/5`,
        codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }
      }
    })
  const command = {
    type: 'commandExecution',
    id: 'run-1',
    command: 'sleep 9',
    status: 'inProgress'
  }
  send('turn/started', 'turn-a', { turn: { id: 'turn-a' } })
  send('item/started', 'turn-a', { item: command })
  send('turn/completed', 'turn-a', { turn: { id: 'turn-a', status: 'completed' } })
  send('turn/started', 'turn-b', { turn: { id: 'turn-b' } })
  send('item/started', 'turn-b', { item: { ...command, id: 'run-2' } })
  shown.length = 0

  retry('turn-b', 2)
  send('item/commandExecution/outputDelta', 'turn-a', { itemId: 'run-1', delta: 'tick' })
  send('item/completed', 'turn-a', { item: { ...command, status: 'completed', exitCode: 0 } })
  retry('turn-a', 5)
  send('item/started', 'turn-b', { item: { ...command, id: 'run-2' } })
  send('item/agentMessage/delta', 'turn-b', { itemId: 'msg-b', delta: '' })
  expect(shown).toEqual(['turn-b 2'])
  send('item/started', 'turn-b', { item: { type: 'agentMessage', id: 'msg-b', text: '' } })
  expect(shown).toEqual(['turn-b 2', 'cleared'])

  // The finished turn's id, used again, is new work here.
  retry('turn-b', 3)
  send('item/started', 'turn-b', { item: command })
  expect(shown).toEqual(['turn-b 2', 'cleared', 'turn-b 3', 'cleared'])
})

it('keeps a retry through older tool work and clears it on new model work', () => {
  const retry = {
    willRetry: true,
    error: {
      message: 'Reconnecting... 2/5',
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }
    }
  }
  const item = (type: string, fields = {}) => ({ item: { type, id: type, ...fields } })
  const afterRetry = (method: string, params: unknown) => {
    const read = createCodexProviderActivityReader()
    expect(read('error', retry)?.retry?.attempt).toBe(2)
    return read(method, params)
  }
  for (const [method, params] of [
    ['item/completed', item('commandExecution', { command: 'ls', status: 'completed' })],
    ['item/completed', item('sleep', { durationMs: 5_000 })],
    ['item/commandExecution/outputDelta', { itemId: 'c', delta: 'ok' }],
    ['item/mcpToolCall/progress', { itemId: 'm', message: 'Fetching pages' }],
    ['item/started', item('userMessage', { content: [] })],
    ['item/started', item('subAgentActivity', { agentThreadId: 'child', kind: 'started' })],
    ['item/agentMessage/delta', { itemId: 'a', delta: '' }],
    ['item/plan/delta', { itemId: 'p', delta: '' }],
    ['item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex: 0, delta: '' }],
    ['item/reasoning/summaryPartAdded', { itemId: 'r', summaryIndex: 0 }],
    ['item/completed', item('agentMessage', { text: '' })],
    ['item/completed', item('reasoning', { summary: [], content: [] })]
  ] as const) {
    expect(afterRetry(method, params), method).toBeUndefined()
  }
  for (const [method, params] of [
    ['item/started', item('commandExecution', { command: 'ls', status: 'inProgress' })],
    ['item/agentMessage/delta', { itemId: 'a', delta: 'Done' }],
    ['item/completed', item('agentMessage', { text: 'Done' })],
    ['item/completed', item('reasoning', { summary: ['Checked config'], content: [] })],
    ['error', { willRetry: false, error: { message: 'Gave up' } }]
  ] as const) {
    expect(afterRetry(method, params), method).toBeNull()
  }
})

it('clears the last words when a step that draws its own row starts', () => {
  const read = createCodexProviderActivityReader()
  const item = { type: 'sleep', id: 's', durationMs: 5_000 }
  expect(read('item/started', { item })).toEqual({ text: 'Waiting for 5s' })
  for (const type of ['agentMessage', 'reasoning', 'commandExecution', 'enteredReviewMode']) {
    expect(read('item/started', { item: { type, id: type } }), type).toBeNull()
  }
})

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

it('keeps the partial reply when a retry is stopped before it writes a reply', () => {
  for (const announced of [true, false]) {
    for (const attempt of ['empty reply', 'reasoning'] as const) {
      const rec = textTurnRecorder()
      rec.message('item/started', 'draft')
      rec.delta('draft', 'Partial reply')
      rec.translator.flush()
      if (announced) {
        rec.send('error', { willRetry: true, error: { message: 'Reconnecting... 1/5' } })
      }
      if (attempt === 'reasoning') {
        rec.send('item/started', { item: { type: 'reasoning', id: 'think', summary: [] } })
        rec.send('item/reasoning/summaryTextDelta', { itemId: 'think', delta: 'Thinking' })
      }
      rec.message('item/started', 'retry')
      expect(rec.completeTurn('interrupted')).toEqual([
        ['codex:t:turn-1:1', expect.stringContaining('Partial reply')]
      ])
      expect(rec.tombstones).toEqual([])
    }
  }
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

it('keeps the end of a reply whose last text adds nothing, on the wire and in a reopened journal', async () => {
  const words = 'All tests pass.'
  const growing = {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: words }]
  }
  const ended = { ...growing, state: 'completed', completedAt: 5_000 }
  // Codex can send a reply's start and its pieces, only its pieces, or all its words on its start.
  const replyBodies = (startText: string | null, pieces: boolean): AgentJournalMessageItem[] => {
    const bodies: AgentJournalMessageItem[] = []
    const translator = createCodexJournalTranslator({
      sink: {
        appendItem: (_identity, body) => body.kind === 'message' && bodies.push(body),
        appendTombstone: () => {},
        publish: () => {}
      }
    })
    const send = (method: string, params: Record<string, unknown>): void => {
      translator.handle({
        type: 'notification',
        sessionId: 's',
        threadId: 't',
        method,
        params: { threadId: 't', turnId: 'turn-1', ...params },
        observedAt: 5_000
      })
    }
    const item = { type: 'agentMessage', id: 'msg', text: '' }
    send('turn/started', { turn: { id: 'turn-1' } })
    if (startText !== null) {
      send('item/started', { item: { ...item, text: startText } })
    }
    if (pieces) {
      send('item/agentMessage/delta', { itemId: 'msg', delta: words })
    }
    translator.flush()
    send('item/completed', { item })
    return bodies.slice(-2)
  }
  const bodies = replyBodies('', true)
  expect(bodies).toEqual([growing, ended])
  expect(replyBodies(null, true)).toEqual([growing, ended])
  expect(replyBodies(words, false)).toEqual([growing, ended])

  const read = createAgentSessionTextAppendReader({})
  const wire = sendingTextAppends((event: AgentSessionSubscribeEvent) => read(event), {})
  const received = bodies.map((body, index) =>
    wire({
      type: 'batch',
      sessionId: 's',
      batch: {
        cursor: { epoch: 'e', sequence: 1 + index },
        items: [{ itemId: 'msg', sequence: 1, observedAt: 1, revision: 1 + index, body }],
        removedItemIds: [],
        submissions: []
      }
    })
  )
  expect(received.at(-1)).toMatchObject({ batch: { items: [{ body: ended }] } })

  // With tail writes off, a stream's words can all be saved before its end is known.
  const streamed: AgentJournalMessageItem[] = []
  const dir = mkdtempSync(join(tmpdir(), 'reply-end-'))
  setJournalTextTailWrites(false)
  try {
    const timeline = createProviderTimelineAssembler({
      sink: {
        tryAppendTransition: ({ steps, onResolved }) => {
          for (const step of steps) {
            if (step.kind === 'item' && step.resolution.kind === 'text-snapshot') {
              const { body } = step.resolution
              if (body.kind === 'message') {
                streamed.push(body)
              }
            }
          }
          onResolved?.(steps.map(() => ({ kind: 'committed', wrote: true })))
          return { accepted: true }
        }
      },
      sessionId: 's',
      agent: 'pi',
      generation: 'g',
      namespace: 'n',
      schedule: () => () => {}
    })
    const text = { channel: 'assistant', text: 'All tests pass.' } as const
    timeline.apply({ type: 'text.delta', item: { id: 'msg' }, ...text })
    timeline.apply({ type: 'text.close', item: { id: 'msg' } })
    const streamedEnd = { ...ended, completedAt: expect.any(Number) }
    expect(streamed).toEqual([growing, streamedEnd])

    const db = new Database(join(dir, 'journal.db'))
    const { commit } = messageFixture(db)
    for (const [id, saves] of Object.entries({ codex: bodies, streamed })) {
      for (const body of saves) {
        await commit({ ...message('All tests pass.', id), body })
      }
    }
    db.close()
    const reopened = openJournalDomainDatabase(join(dir, 'journal.db')).db
    const saved = readJournalDomainClientForms(reopened, target, ['orca:codex', 'orca:streamed'])
    expect([...saved.values()].map(({ item }) => item.body)).toEqual([ended, streamedEnd])
    reopened.close()
  } finally {
    setJournalTextTailWrites(true)
    rmSync(dir, { recursive: true, force: true })
  }
})

it('says the context is full only once compacting has failed too', () => {
  const { send, rows } = textTurnRecorder()
  const contextCompaction = (id: string) => ({ item: { type: 'contextCompaction', id } })
  const general = "Codex couldn't finish this response."
  const full = 'Context is full. Start a new chat to continue.'
  const refuse = (turnId: string): string | undefined => {
    const error = {
      message: "Codex ran out of room in the model's context window.",
      codexErrorInfo: 'contextWindowExceeded'
    }
    send('error', { turnId, error, willRetry: false })
    send('turn/completed', { turnId, turn: { id: turnId, status: 'failed', error } })
    const written = [...rows.values()].join()
    const shown = [general, full].find((text) => written.includes(text))
    rows.clear()
    return shown
  }
  // One long turn that compacted twice, then the first refusal: the next message can still compact.
  for (const id of ['c1', 'c2']) {
    send('item/started', contextCompaction(id))
    send('item/completed', contextCompaction(id))
  }
  expect(refuse('turn-1')).toBe(general)

  // A compaction the person stopped did not fail: the next refusal can recover as well.
  send('turn/started', { turnId: 'turn-s', turn: { id: 'turn-s' } })
  send('item/started', { turnId: 'turn-s', ...contextCompaction('cs') })
  send('turn/completed', { turnId: 'turn-s', turn: { id: 'turn-s', status: 'interrupted' } })
  send('turn/started', { turnId: 'turn-r', turn: { id: 'turn-r' } })
  expect(refuse('turn-r')).toBe(general)

  send('turn/started', { turnId: 'turn-2', turn: { id: 'turn-2' } })
  send('item/started', { turnId: 'turn-2', ...contextCompaction('c3') })
  expect(refuse('turn-2')).toBe(full)

  // Codex does not try to compact again; every later message is refused at once.
  send('turn/started', { turnId: 'turn-3', turn: { id: 'turn-3' } })
  expect(refuse('turn-3')).toBe(full)
})

it('tells only people with their own Codex to update, and only when the version is refused', () => {
  const refusal = (
    ownCliVersion: string | undefined,
    message: string,
    codexErrorInfo: unknown = 'badRequest'
  ) => {
    const rows: unknown[] = []
    const translator = createCodexJournalTranslator({
      ownCliVersion: () => ownCliVersion,
      sink: {
        appendItem: (_identity, body) => {
          if (body.kind === 'status') {
            rows.push(body)
          }
        },
        appendTombstone: () => {},
        publish: () => {}
      }
    })
    const send = (method: string, params: Record<string, unknown>) =>
      translator.handle({ type: 'notification', sessionId: 's', threadId: 't', method, params })
    send('turn/started', { threadId: 't', turn: { id: 'turn-1' } })
    const error = { message, codexErrorInfo }
    send('error', { threadId: 't', turnId: 'turn-1', error, willRetry: false })
    translator.flush()
    return rows
  }
  const tooOld =
    '{"type":"error","status":400,"error":{"message":"The \'gpt-6.3-astra\' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again."}}'
  const denied =
    "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account."
  expect(refusal('0.170.0', tooOld)).toEqual([
    {
      kind: 'status',
      tone: 'error',
      text: 'GPT-6.3 Astra requires a newer Codex CLI.',
      failure: {
        kind: 'modelUnavailable',
        cliTooOld: { model: 'GPT-6.3 Astra', agent: 'codex', cliVersion: '0.170.0' }
      }
    }
  ])
  expect(refusal(undefined, tooOld)).toEqual([
    {
      kind: 'status',
      tone: 'error',
      text: "Codex couldn't use GPT-6.3 Astra. Pick another model and send again.",
      failure: { kind: 'modelUnavailable', cliTooOld: { model: 'GPT-6.3 Astra' } }
    }
  ])
  const quoted = `Model 'x' does not exist. Previous error: ${tooOld}`
  for (const other of [
    refusal('0.170.0', denied),
    refusal('0.170.0', quoted),
    refusal('0.170.0', tooOld, 'modelNotFound')
  ]) {
    expect(JSON.stringify(other)).not.toContain('cliTooOld')
  }
})

it.each(['on its start', 'in a piece without a start'])(
  'saves the end of a thought whose words came %s',
  (words) => {
    const bodies: unknown[] = []
    const translator = createCodexJournalTranslator({
      sink: {
        appendItem: (_identity, body) => body.kind === 'message' && bodies.push(body),
        appendTombstone: () => {},
        publish: () => {}
      }
    })
    const item = { type: 'reasoning', id: 'r', summary: ['checking'], content: [] }
    const send = (method: string, params: Record<string, unknown>, observedAt: number): void => {
      translator.handle({
        type: 'notification',
        sessionId: 's',
        threadId: 't',
        method,
        params: { threadId: 't', turnId: 'turn-1', ...params },
        observedAt
      })
    }
    send('turn/started', { turn: { id: 'turn-1' } }, 500)
    if (words === 'on its start') {
      send('item/started', { item }, 1_000)
    } else {
      send('item/reasoning/summaryTextDelta', { itemId: 'r', delta: 'checking' }, 1_000)
    }
    send('item/completed', { item }, 6_000)
    expect(bodies.at(-1)).toMatchObject({
      role: 'reasoning',
      state: 'completed',
      completedAt: 6_000
    })
  }
)

it.each([
  'stream disconnected before completion: stream closed before response.completed',
  'stream disconnected before completion: websocket closed by server before response.completed'
])('keeps the earlier HTTP failure in just the turn that ends with %s', (disconnect) => {
  const { send, rows, translator } = textTurnRecorder()
  const cause =
    'unexpected status 503 Service Unavailable: Audio processing is temporarily unavailable.'
  const retry = (status: number | null, additionalDetails: string, turnId = 'turn-1') =>
    send('error', {
      turnId,
      willRetry: true,
      error: {
        message: 'Reconnecting...',
        additionalDetails,
        codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: status } }
      }
    })
  retry(503, `${cause} password=example`)
  retry(null, disconnect)
  const error = { message: disconnect, codexErrorInfo: 'other' }
  send('error', { willRetry: false, error })
  send('turn/completed', { turn: { id: 'turn-1', status: 'failed', error } })
  send('turn/started', { turnId: 'turn-2', turn: { id: 'turn-2' } })
  send('turn/completed', { turnId: 'turn-2', turn: { id: 'turn-2', status: 'failed', error } })
  // Output after the 503 means the service recovered, so the later closure is its own failure.
  send('turn/started', { turnId: 'turn-3', turn: { id: 'turn-3' } })
  retry(503, cause, 'turn-3')
  send('item/started', { turnId: 'turn-3', item: { type: 'agentMessage', id: 'reply', text: '' } })
  retry(null, disconnect, 'turn-3')
  send('turn/completed', { turnId: 'turn-3', turn: { id: 'turn-3', status: 'failed', error } })
  translator.dispose()
  const details = [...rows.values()]
    .map((row) => JSON.parse(row).failure)
    .filter((failure) => failure?.kind === 'providerResponseFailed')
    .map((failure) => failure.detail.text)
  expect(details).toEqual([`${disconnect}\n${cause} password=[redacted]`, disconnect, disconnect])
})
