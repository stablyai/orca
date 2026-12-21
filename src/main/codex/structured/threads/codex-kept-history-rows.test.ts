import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { RelayedProviderContinuation } from '../../../provider-relay/relayed-provider-continuation'
import { CodexAppServerFrameSizeError } from '../../app-server/codex-app-server-frame-size-error'
import { CODEX_RELAY_ITEM_CONTINUATION } from '../../app-server/codex-relay-item-continuation'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { healLegacyKeptCodexMcpElicitations, reopenKeptCodexState } from './codex-kept-reopen'
import { openKeptCodexState } from './codex-kept-snapshot'
import {
  chat,
  SESSION,
  STARTED_AT,
  THREAD,
  turn
} from './codex-thread-catch-up-contract-test-fixture'

type Chat = Awaited<ReturnType<typeof chat>>

it('extends a saved terminal continuation across a Codex resume', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  await c.open([turn(0)])
  await c.open([turn(0), turn(1)])
  expect((await c.texts()).filter((text) => text === '(continued-outside)')).toHaveLength(1)

  await c.reopen()
  await c.open([turn(0), turn(1), turn(2)])

  expect(await c.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    '(continued-outside)',
    'user:ask 1',
    'assistant:answer 1',
    'user:ask 2',
    'assistant:answer 2'
  ])
})

it('commits a split history page in order only if both halves still match discovery', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  let changed = true
  const connection = {
    request: async (method: string, params?: Record<string, unknown>) => {
      const full = params?.itemsView === 'full'
      if (params?.limit !== 1) {
        if (full) {
          throw new CodexAppServerFrameSizeError(method, 200, 150)
        }
        return { data: [turn(1, 'summary'), turn(0, 'summary')], nextCursor: null }
      }
      if (params.cursor === 'older') {
        return { data: [turn(0)], nextCursor: null }
      }
      const newer = full ? turn(changed ? 2 : 1) : turn(1, 'summary')
      return { data: [newer], nextCursor: 'older' }
    }
  }
  await c.open([], { connection })
  expect(await c.texts()).toEqual([])

  changed = false
  await c.open([], { connection })
  await c.reopen()
  expect(await c.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    'user:ask 1',
    'assistant:answer 1'
  ])
})

/** Streams `turn-0` live until its reply holds `partial`, then stops listening. */
async function streamRunningTurn(c: Chat, clock: { now: number }, partial: string) {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'ask 0' }]
  }
  const clientMessageId = 'send-0'
  await c.journal.appendSubmission({
    clientMessageId,
    body,
    payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, body),
    fence: 1,
    handoverRecorded: true
  })
  const translator = createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD,
    now: () => clock.now
  })
  const send = (method: string, params: Record<string, unknown>) =>
    translator.handle({
      type: 'notification',
      sessionId: SESSION,
      threadId: THREAD,
      method,
      params: { threadId: THREAD, ...params }
    })
  const turnId = 'turn-0'
  send('turn/started', { turn: { id: turnId, status: 'inProgress', startedAt: STARTED_AT } })
  const prompt = { type: 'userMessage', id: 'u-0', clientId: clientMessageId, content: body.blocks }
  send('item/started', { turnId, item: prompt })
  send('item/completed', { turnId, item: prompt })
  await c.journal.resolveDispatch({
    clientMessageId,
    fence: 1,
    state: 'accepted',
    providerIdentity: { provider: 'codex', threadId: THREAD, turnId, ordinal: 0 }
  })
  const reply = { type: 'agentMessage', id: 'a-0', text: '' }
  send('item/started', { turnId, item: reply })
  send('item/agentMessage/delta', { turnId, itemId: reply.id, delta: partial })
  translator.flush()
  await c.deferred.drained()
  translator.dispose()
  return { prompt, reply }
}

it('settles a streamed running reply only from a terminal Codex history turn', async () => {
  const clock = { now: STARTED_AT * 1000 + 125 }
  const c = await chat(clock)
  const { prompt, reply } = await streamRunningTurn(c, clock, 'answer so')
  clock.now += 60_000

  // An in-progress snapshot may lag the streamed text, so it must not shorten it.
  const running = { ...turn(0), status: 'inProgress', completedAt: undefined }
  await c.open([{ ...running, items: [prompt, { ...reply, text: 'answer' }] }], {
    liveTurns: true
  })
  expect(await c.texts()).toEqual(['user:ask 0', 'assistant:answer so'])

  // Codex 0.154 reports completion on the turn without a timestamp on the message.
  const completed = { ...turn(0), items: [prompt, { ...reply, text: 'answer 0' }] }
  await c.open([completed], { liveTurns: true })
  await c.reopen()
  await c.open([completed], { liveTurns: true })
  expect(await c.texts()).toEqual(['user:ask 0', 'assistant:answer 0'])
})

/** Opens the saved turn through a shared-server rebuild or an interrupted relay. */
async function reopenKept(
  c: Chat,
  turns: unknown[],
  relay?: {
    itemBody: Chat['journal']['reads']['itemBody']
    keep: () => Promise<void>
    onError: (threadId: string, error: unknown) => void
  }
) {
  const translator = createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD
  })
  await openKeptCodexState({
    connection: {
      request: async () => ({ data: turns, nextCursor: null }),
      relay: {
        ...(relay ? { reattached: true, keep: relay.keep } : { reattached: false, rebuilt: true }),
        ownServer: false,
        releaseOutput: () => {},
        endedWork: () => undefined,
        openWork: () => undefined
      }
    },
    translator,
    chatKey: SESSION,
    threadId: THREAD,
    journal: relay
      ? { reads: { visitItems: c.journal.reads.visitItems, itemBody: relay.itemBody } }
      : c.journal,
    timeoutMs: 5_000,
    onError:
      relay?.onError ??
      ((_threadId, error) => {
        throw error
      })
  }).catch((error: unknown) => {
    translator.dispose()
    throw error
  })
  const notify = (method: string, params: unknown) =>
    translator.handle({
      type: 'notification',
      sessionId: SESSION,
      threadId: THREAD,
      method,
      params
    })
  const complete = (turnId: string, item: unknown) =>
    notify('item/completed', { threadId: THREAD, turnId, item })
  return { translator, complete, notify }
}

it.each(['inProgress', 'completed'])(
  'keeps async updates when replaying a renamed reply with snapshot status %s',
  async (status) => {
    const c = await chat({ now: 1_700_000_000_000 })
    const turnId = 'turn-a'
    const user = { type: 'userMessage', id: 'user', content: [] }
    const note = (id: string) => ({ type: 'agentMessage', id, text: id, delivery: 'async' })
    const answer = { type: 'agentMessage', id: 'final', text: 'Answer' }
    const live = createCodexJournalTranslator({
      sink: c.deferred.sink,
      primaryThreadId: () => THREAD
    })
    const send = (translator: typeof live, method: string, params: Record<string, unknown>) => {
      const admission = translator.handle({
        type: 'notification',
        sessionId: SESSION,
        threadId: THREAD,
        method,
        params: { threadId: THREAD, turnId, ...params }
      })
      expect(admission.accepted).toBe(true)
    }
    const draft = (translator: typeof live) => {
      send(translator, 'item/started', { item: { type: 'agentMessage', id: 'stream', text: '' } })
      send(translator, 'item/agentMessage/delta', { itemId: 'stream', delta: 'Draft' })
      translator.flush()
    }
    const drain = async (translator: typeof live) => {
      translator.flush()
      expect((await c.deferred.drained()).ok).toBe(true)
      translator.dispose()
    }
    send(live, 'turn/started', { turn: { id: turnId } })
    send(live, 'item/completed', { item: user })
    send(live, 'item/completed', { item: note('Before') })
    draft(live)
    send(live, 'item/completed', { item: note('During') })
    send(live, 'item/completed', { item: note('Later') })
    if (status === 'completed') {
      send(live, 'item/completed', { item: answer })
      send(live, 'turn/completed', { turn: { id: turnId, status } })
    }
    await drain(live)

    // Codex lists updates in completion order and omits the provisional ID.
    const items = [user, note('Before'), note('During'), note('Later')]
    if (status === 'inProgress') {
      await c.reopen()
      const { translator, complete } = await reopenKept(c, [{ id: turnId, status, items }])
      send(translator, 'item/agentMessage/delta', { itemId: 'stream', delta: ' tail' })
      translator.flush()
      expect(complete(turnId, answer).accepted).toBe(true)
      await drain(translator)
      expect(await c.texts()).toEqual([
        'assistant:Before',
        'assistant:Answer',
        'assistant:During',
        'assistant:Later'
      ])
      return
    }
    const snapshot = { id: turnId, status, items: [...items, answer] }
    for (const replayStart of [false, true]) {
      await c.reopen()
      const { translator, complete } = await reopenKept(c, [snapshot])
      if (replayStart) {
        draft(translator)
      }
      const text = replayStart ? 'Replayed' : 'Updated'
      expect(complete(turnId, { ...answer, text }).accepted).toBe(true)
      await drain(translator)
      expect(await c.texts()).toEqual([
        'assistant:Before',
        `assistant:${text}`,
        'assistant:During',
        'assistant:Later'
      ])
    }
  }
)

it.each(['stream', 'renamed'])(
  'preserves both answers across two reattaches when a cut stream finishes as %s',
  async (id) => {
    const c = await chat({ now: 1_700_000_000_000 })
    const turnId = 'turn-a'
    const user = { type: 'userMessage', id: 'u', content: [] }
    const note = { type: 'agentMessage', id: 'note', text: 'Update', delivery: 'async' }
    const answer = { type: 'agentMessage', id, text: 'First answer' }
    const next = { type: 'agentMessage', id: 'next', text: 'Second answer' }
    const running = { id: turnId, status: 'inProgress' }
    const live = await reopenKept(c, [{ ...running, items: [user] }])
    const drain = async ({ translator }: typeof live) => {
      translator.flush()
      expect((await c.deferred.drained()).ok).toBe(true)
      translator.dispose()
    }
    const at = { threadId: THREAD, turnId }
    const item = { type: 'agentMessage', id: 'stream', text: '' }
    const delta = (text: string) => ({ ...at, itemId: item.id, delta: text })
    expect(live.notify('item/started', { ...at, item }).accepted).toBe(true)
    expect(live.notify('item/agentMessage/delta', delta('Draft')).accepted).toBe(true)
    expect(live.complete(turnId, note).accepted).toBe(true)
    await drain(live)
    expect(await c.texts()).toEqual(['assistant:Draft', 'assistant:Update'])

    // The snapshot omits the stream. The relay only kept its tail and completion.
    await c.reopen()
    const resumed = await reopenKept(c, [{ ...running, items: [user, note] }])
    const relay = new RelayedProviderContinuation(
      CODEX_RELAY_ITEM_CONTINUATION,
      'r',
      10,
      12,
      null,
      new Set([JSON.stringify([THREAD, 'stream'])])
    )
    const replay = (seq: number, method: string, params: unknown) => {
      for (const line of relay.lines(seq, JSON.stringify({ method, params }), undefined)) {
        const frame: { method: string; params: unknown } = JSON.parse(line)
        expect(resumed.notify(frame.method, frame.params).accepted).toBe(true)
      }
    }
    replay(11, 'item/agentMessage/delta', delta(' tail'))
    resumed.translator.flush()
    replay(12, 'item/completed', { ...at, item: answer })
    expect(resumed.complete(turnId, next).accepted).toBe(true)
    await drain(resumed)
    const expected = ['assistant:First answer', 'assistant:Update', 'assistant:Second answer']
    expect(await c.texts()).toEqual(expected)

    await c.reopen()
    const items = [user, note, answer, next]
    const again = await reopenKept(c, [{ id: turnId, status: 'completed', items }])
    expect(again.complete(turnId, next).accepted).toBe(true)
    await drain(again)
    expect(await c.texts()).toEqual(expected)
  }
)

it('keeps unread output on a persistent order read failure and recovers a transient failure in place', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const turnId = 'turn-a'
  const user = { type: 'userMessage', id: 'u', content: [] }
  const answer = { type: 'agentMessage', id: 'reply', text: 'Answer' }
  const note = { type: 'agentMessage', id: 'note', text: 'Update', delivery: 'async' }
  const saved = await reopenKept(c, [{ id: turnId, status: 'inProgress', items: [user] }])
  expect(saved.complete(turnId, answer).accepted).toBe(true)
  expect(saved.complete(turnId, note).accepted).toBe(true)
  expect((await c.deferred.drained()).ok).toBe(true)
  saved.translator.dispose()
  await c.reopen()

  const turn = { id: turnId, status: 'completed', items: [user, note, answer] }
  const failure = new Error('journal reader exited')
  const errors: unknown[] = []
  let kept = false
  const open = (failures: number) => {
    let remaining = failures
    return reopenKept(c, [turn], {
      keep: async () => {
        kept = true
      },
      onError: (_, error) => errors.push(error),
      itemBody: async (key) => {
        if (key === `codex:${THREAD}:${turnId}:2` && remaining > 0) {
          remaining--
          throw failure
        }
        return c.journal.reads.itemBody(key)
      }
    })
  }

  await expect(open(2)).rejects.toMatchObject({
    name: 'AgentSessionStartFailure',
    retry: 'never',
    cause: { code: 'attach-failed' },
    fact: { kind: 'startFailed', neverReachedAgent: true, detail: { audience: 'person' } }
  })
  expect(kept).toBe(true)
  expect(await c.texts()).toEqual(['assistant:Answer', 'assistant:Update'])

  kept = false
  errors.length = 0
  const resumed = await open(1)
  expect(errors).toContain(failure)
  expect(kept).toBe(false)
  expect(resumed.complete(turnId, { ...answer, text: 'Revised' }).accepted).toBe(true)
  resumed.translator.flush()
  expect((await c.deferred.drained()).ok).toBe(true)
  resumed.translator.dispose()
  expect(await c.texts()).toEqual(['assistant:Revised', 'assistant:Update'])
})

async function toolRows(c: Chat) {
  return (await readTestJournalItems(c.journal)).flatMap(({ body }) =>
    body.kind === 'tool-call' ? [[JSON.stringify(body.input), body.state]] : []
  )
}

it('updates backfilled history tool rows in place when they finish between catch-up and shared-server reopen', async () => {
  const clock = { now: 1_700_000_000_000 }
  const c = await chat(clock)
  const runningCmd = {
    type: 'commandExecution',
    id: 'cmd-race',
    command: 'echo hi',
    cwd: '/w',
    status: 'inProgress'
  }
  const completedCmd = {
    ...runningCmd,
    status: 'completed',
    aggregatedOutput: 'hi\n',
    exitCode: 0
  }
  const runningMcp = {
    type: 'mcpToolCall',
    id: 'mcp-race',
    server: 'github',
    tool: 'get_issue',
    arguments: { number: 56028 },
    status: 'inProgress'
  }
  const completedMcp = {
    ...runningMcp,
    status: 'completed',
    result: { content: [{ type: 'text', text: 'ok' }] }
  }

  const runningTurn = {
    id: 'turn-live',
    status: 'inProgress',
    itemsView: 'full',
    startedAt: 1_700_000_000,
    items: [runningCmd, runningMcp]
  }
  await c.open([runningTurn], { liveTurns: true })

  const completedTurn = {
    ...runningTurn,
    items: [completedCmd, completedMcp]
  }
  const { translator, complete } = await reopenKept(c, [completedTurn])
  complete('turn-live', completedCmd)
  complete('turn-live', completedMcp)
  translator.flush()
  await c.deferred.drained()

  expect(await toolRows(c)).toEqual([
    ['{"command":"echo hi","cwd":"/w"}', 'completed'],
    ['{"number":56028}', 'completed']
  ])
})

it('keeps a backfilled row to its own turn when Codex reuses a tool item id', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const call = (query: string, status: string) => ({
    type: 'mcpToolCall',
    id: 'call_0',
    server: 's',
    tool: 't',
    arguments: { query },
    status,
    ...(status === 'completed'
      ? { result: { content: [{ type: 'text', text: `out ${query}` }] } }
      : {})
  })
  const turnOf = (n: number, query: string) => ({
    id: `turn-${n}`,
    status: 'inProgress',
    itemsView: 'full',
    startedAt: 1_700_000_000 + n * 100,
    items: [call(query, 'inProgress')]
  })
  const turns = [turnOf(1, 'first'), turnOf(2, 'second')]
  await c.open(turns, { liveTurns: true })
  const { translator, complete } = await reopenKept(c, turns.toReversed())

  complete('turn-1', call('first', 'completed'))
  complete('turn-3', call('third', 'completed'))
  translator.flush()
  await c.deferred.drained()

  expect(await toolRows(c)).toEqual([
    ['{"query":"first"}', 'completed'],
    ['{"query":"second"}', 'running'],
    ['{"query":"third"}', 'completed']
  ])
})

it('still reopens a kept chat and logs when legacy MCP elicitation heal reading fails', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const translator = createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD
  })
  const readError = new Error('sqlite busy during heal')
  const errors: { threadId: string; error: unknown }[] = []
  const snapshot = await reopenKeptCodexState({
    connection: {
      request: async () => ({
        data: [
          {
            id: 'turn-live',
            status: 'inProgress',
            itemsView: 'full',
            startedAt: 1_700_000_000,
            items: []
          }
        ],
        nextCursor: null
      }),
      relay: {
        relayId: 'r-heal-read-err',
        reattached: true,
        ownServer: true,
        releaseOutput: () => {},
        endedWork: () => undefined,
        openWork: () => undefined
      }
    },
    translator,
    sessionId: SESSION,
    threadId: THREAD,
    journal: {
      reads: {
        itemBody: c.journal.reads.itemBody,
        visitItems: async (filter, visit) => {
          if (filter.kinds.includes('approval')) {
            throw readError
          }
          await c.journal.reads.visitItems(filter, visit)
        }
      }
    },
    timeoutMs: 5_000,
    onError: (threadId, error) => {
      errors.push({ threadId, error })
    }
  })

  expect(snapshot.turns.map((turn) => turn.turnId)).toEqual(['turn-live'])
  expect(errors).toEqual([{ threadId: THREAD, error: readError }])
})

it('logs and reports 0 healed when tombstone admission is rejected', async () => {
  const errors: unknown[] = []
  const count = await healLegacyKeptCodexMcpElicitations({
    relayId: 'r-heal-reject',
    journal: {
      reads: {
        visitItems: async (_filter, visit) => {
          const itemId = `orca:${encodeURIComponent(`codex-prompt:${THREAD}:mcp-elicitation:11111111-1111-4111-8111-111111111111:101`)}`
          const body = {
            kind: 'approval' as const,
            title: 'Allow Gmail to send an email?',
            detail: null,
            options: [{ id: 'accept', label: 'Allow', intent: 'allow_once' as const }],
            resolution: {
              state: 'pending' as const,
              selectedOptionId: null,
              resolvedBy: null,
              resolvedAt: null
            }
          }
          visit(
            itemId,
            1,
            body,
            {},
            { itemId, revision: 1, body, sequence: 1, observedAt: 1_700_000_000_000 }
          )
        }
      }
    },
    translator: {
      tombstonePrompts: () => ({ accepted: false, reason: 'closed' })
    },
    onError: (error) => errors.push(error)
  })

  expect(count).toBe(0)
  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toContain('closed')
})
