// A turn/start Codex steers into a turn already running joins that turn, which another send opened:
// its echo there records the join, as a steer's does, so whom the turn answered (and who typed in
// it) includes it. A start that opens its own fresh turn records no join.
import { describe, expect, it, vi } from 'vitest'
import { readCodexDispatchEcho } from './codex-dispatch-receipt-correlation'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { codexAcquisitionNotificationHandler } from '../acquisition/codex-structured-acquisition-notification'
import { CodexAcquisitionWindow } from '../acquisition/codex-structured-acquisition-window'
import {
  codexAcceptedSend,
  codexEchoVia
} from '../journal/codex-structured-journal-translation-turns'

const { running } = vi.hoisted((): { running: { turnId: string | null } } => ({
  running: { turnId: null }
}))
// The provider's own answers: whether a turn runs, and (below) the turn/start reply.
vi.mock('./codex-structured-turn-open-wait', () => ({
  codexRunningOrOpeningTurn: async () => running.turnId,
  codexStopTarget: () => null
}))
// Fresh input needs no permission prompt here; the write itself is the real one.
vi.mock('./codex-structured-turn-permission', () => ({
  admitCodexTurnPermission: async (
    _host: unknown,
    _admit: unknown,
    write: (permission: Record<string, unknown>) => { response: Promise<unknown> }
  ) => write({}).response
}))

import { dispatchCodexTurn, startCodexTurn } from './codex-structured-turn-start'

const body = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'go' }]
} satisfies Parameters<typeof dispatchCodexTurn>[1]['body']

it('attributes identical sends to their own replies when untagged echoes arrive out of order', async () => {
  const receipts: [string, string][] = []
  const dispatchEchoes = createCodexDispatchEchoes(undefined, (id, identity) => {
    if (identity.provider === 'codex') {
      receipts.push([id, identity.turnId])
    }
  })
  const written = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const replies = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()]
  const request = vi.fn(
    (_method: string, { clientUserMessageId }: { clientUserMessageId: string }) => {
      const index = clientUserMessageId === 'first' ? 0 : 1
      written[index].resolve()
      return replies[index].promise
    }
  )
  const host = {
    threadId: 'thread',
    options: new Map(),
    dispatchEchoes,
    connection: { request }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatch reads only these host fields.
  const codexHost = host as unknown as Parameters<typeof dispatchCodexTurn>[0]
  const send = (clientMessageId: string) =>
    dispatchCodexTurn(codexHost, { body, clientMessageId, sessionId: 'chat' }, 1000)
  running.turnId = null
  const first = send('first')
  await written[0].promise
  const second = send('second')
  await written[1].promise

  const echo = (turnId: string, text = 'go') =>
    readCodexDispatchEcho(
      { id: `user-${turnId}`, type: 'userMessage', content: [{ type: 'text', text }] },
      { provider: 'codex', threadId: 'thread', turnId, ordinal: 0 },
      dispatchEchoes
    )
  expect(echo('turn-2')).toBeNull()
  replies[0].resolve({ turn: { id: 'turn-1' } })
  await first
  replies[1].resolve({ turn: { id: 'turn-2' } })
  await second
  expect(receipts).toEqual([['second', 'turn-2']])
  expect(echo('turn-1', 'provider-adjusted content')?.clientMessageId).toBe('first')
})

it('does not give an ambiguous steer echo to either send sharing the turn', () => {
  const echoes = createCodexDispatchEchoes()
  const identity = { provider: 'codex' as const, threadId: 'thread', turnId: 'turn', ordinal: 2 }
  const user = { type: 'userMessage', id: 'turn-item', content: [{ type: 'text', text: 'go' }] }
  const beforeEitherWrite = echoes.latestSequence()
  for (const id of ['first', 'second']) {
    echoes.arm(id)
    echoes.expect(id, 'thread', 'steer', 'turn')
    echoes.bindTurn(id, 'thread', 'turn', 'steer')
  }
  expect(readCodexDispatchEcho(user, identity, echoes)).toBeNull()
  expect(
    readCodexDispatchEcho({ ...user, clientId: 'first' }, identity, echoes)?.clientMessageId
  ).toBe('first')
  echoes.settle('first')
  expect(readCodexDispatchEcho(user, identity, echoes)?.clientMessageId).toBe('first')
  expect(
    readCodexDispatchEcho({ ...user, id: 'old-replay' }, identity, echoes, {
      params: { turnId: 'turn' },
      dispatchSequenceAtReceipt: beforeEitherWrite
    })
  ).toBeNull()
})

it('keeps relay replay outside the writes in this acquisition while exact receipts still apply', () => {
  const echoes = createCodexDispatchEchoes()
  const identity = { provider: 'codex' as const, threadId: 'thread', turnId: 'turn', ordinal: 1 }
  const acquisition = new CodexAcquisitionWindow()
  let recordSeq = 3
  const relay = {
    reattached: true,
    recordSeq: () => recordSeq,
    replayThrough: () => 4
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only reads the connection's relay facts.
  acquisition.connection = { relay } as typeof acquisition.connection
  const read = vi.fn(
    (
      _id: string,
      _method: string,
      params: { item: { type: string; id: string } },
      _at?: number,
      sequence?: number
    ) =>
      readCodexDispatchEcho(params.item, identity, echoes, {
        params,
        dispatchSequenceAtReceipt: sequence
      })
  )
  const receive = codexAcquisitionNotificationHandler({
    acquisition,
    sessionId: 'chat',
    dispatchEchoes: echoes,
    primaryThreadId: () => 'thread',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only handle is called for these notices.
    notificationRetries: { handle: read } as never,
    deliver: (_acquisition, _id, deliver) => {
      deliver()
    },
    now: () => 1_000
  })
  echoes.arm('new-steer')
  echoes.expect('new-steer', 'thread', 'steer', 'turn')
  echoes.bindTurn('new-steer', 'thread', 'turn', 'steer')
  const item = { type: 'userMessage', id: 'old-item' }
  receive('item/completed', { threadId: 'thread', turnId: 'turn', item })
  expect(read.mock.calls[0]?.[4]).toBe(-1)
  expect(read.mock.results[0]?.value).toBeNull()
  receive('item/completed', {
    threadId: 'thread',
    turnId: 'turn',
    item: { ...item, clientId: 'old-steer' }
  })
  expect(read.mock.results[1]?.value?.clientMessageId).toBe('old-steer')
  recordSeq = 5
  receive('item/completed', {
    threadId: 'thread',
    turnId: 'turn',
    item: { ...item, id: 'new-item' }
  })
  expect(read.mock.results[2]?.value?.clientMessageId).toBe('new-steer')
})

it('reconciles a deferred echo after the competing timed-out send receives exact evidence', () => {
  const accepted: string[] = []
  const echoes = createCodexDispatchEchoes(undefined, (id) => accepted.push(id))
  for (const id of ['first', 'second']) {
    echoes.arm(id)
    echoes.expect(id, 'thread', 'start')
  }
  const firstTurn = {
    provider: 'codex' as const,
    threadId: 'thread',
    turnId: 'first-turn',
    ordinal: 0
  }
  const item = { type: 'userMessage', id: 'item' }
  expect(readCodexDispatchEcho(item, firstTurn, echoes)).toBeNull()
  echoes.bindTurn('first', 'thread', 'first-turn', 'start')
  echoes.answered('second', echoes.tick())
  expect(accepted).toEqual([])
  const exact = readCodexDispatchEcho(
    { ...item, clientId: 'second' },
    { ...firstTurn, turnId: 'second-turn' },
    echoes
  )
  expect(exact?.clientMessageId).toBe('second')
  echoes.settle('second')
  expect(accepted).toEqual(['first'])
})

/** A host with one turn running that takes no steer (interrupt-acknowledged), so the send falls
 *  back to turn/start; Codex answers it with `replyTurnId`. */
function hostWith(runningTurnId: string | null, replyTurnId: string) {
  running.turnId = runningTurnId
  const dispatchEchoes = createCodexDispatchEchoes()
  const request = vi.fn(async () => ({ turn: { id: replyTurnId } }))
  const host = {
    threadId: 'thread',
    activeTurnIds: new Set(runningTurnId ? [runningTurnId] : []),
    abortedTurnIds: new Set(runningTurnId ? [runningTurnId] : []),
    options: new Map<string, string>(),
    dispatchEchoes,
    connection: { request }
  }
  return { host, dispatchEchoes, request }
}

async function started(runningTurnId: string | null, replyTurnId: string) {
  const { host, dispatchEchoes, request } = hostWith(runningTurnId, replyTurnId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start path reads only these host fields here.
  const codexHost = host as unknown as Parameters<typeof startCodexTurn>[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send with only the fields the start reads.
  const send = { clientMessageId: 'c2', body, requestedAt: 1 } as unknown as Parameters<
    typeof startCodexTurn
  >[1]
  const answer = await startCodexTurn(codexHost, send)
  expect(request).toHaveBeenCalledWith('turn/start', expect.anything(), expect.anything())
  // The provider's echo of the send, in the turn it landed in.
  const echo = (turnId: string) =>
    codexAcceptedSend(
      'chat',
      { provider: 'codex', threadId: 'thread', turnId, ordinal: 1 },
      dispatchEchoes.sentVia('c2', turnId)
    )
  return { answer, echo }
}

describe('a turn/start written while a turn runs', () => {
  it('joins the running turn when Codex steers it there', async () => {
    const { answer, echo } = await started('turn-1', 'turn-1')
    expect(answer).toMatchObject({ via: 'start' })
    expect(echo('turn-1').answeredInTurn).toMatchObject({ via: 'steer' })
  })

  it('joins a turn Codex answered before Orca saw it start', async () => {
    // An earlier send's turn/start named turn-1; its turn/started is not translated yet.
    const { host, dispatchEchoes } = hostWith(null, 'turn-1')
    dispatchEchoes.arm('c1', 0)
    dispatchEchoes.bindTurn('c1', 'thread', 'turn-1', 'start')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start path reads only these host fields here.
    const codexHost = host as unknown as Parameters<typeof startCodexTurn>[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send with only the fields the start reads.
    const send = { clientMessageId: 'c2', body, requestedAt: 1 } as unknown as Parameters<
      typeof startCodexTurn
    >[1]
    await startCodexTurn(codexHost, send)
    const joined = codexAcceptedSend(
      'chat',
      { provider: 'codex', threadId: 'thread', turnId: 'turn-1', ordinal: 1 },
      dispatchEchoes.sentVia('c2', 'turn-1')
    )
    expect(joined.answeredInTurn).toMatchObject({ via: 'steer' })
  })

  it('joins the turn an earlier start opened, though that start never learned its turn', async () => {
    // A's turn/start timed out: Orca never bound its turn, and nothing is running or opening.
    const { host, dispatchEchoes } = hostWith(null, 'turn-9')
    dispatchEchoes.arm('a', 0)
    dispatchEchoes.expect('a', 'thread', 'start')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start path reads only these host fields here.
    const codexHost = host as unknown as Parameters<typeof startCodexTurn>[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send with only the fields the start reads.
    const send = { clientMessageId: 'c2', body, requestedAt: 1 } as unknown as Parameters<
      typeof startCodexTurn
    >[1]
    // B is written as a start; Codex's reply names some turn, but only the echoes say where it went.
    await startCodexTurn(codexHost, send)
    const echoInto = (clientMessageId: string, turnId: string) => {
      const identity = { provider: 'codex' as const, threadId: 'thread', turnId, ordinal: 0 }
      return codexAcceptedSend(
        'chat',
        identity,
        codexEchoVia(dispatchEchoes, clientMessageId, identity)
      )
    }
    // A's echo opens turn T; B's echo into T joined it.
    expect(echoInto('a', 'turn-t').answeredInTurn).toBeUndefined()
    expect(echoInto('c2', 'turn-t').answeredInTurn).toMatchObject({ via: 'steer' })
    // A repeated echo of A is still its own turn's opener.
    expect(echoInto('a', 'turn-t').answeredInTurn).toBeUndefined()
  })

  it('reads a join the same on a repeated echo after the send settled', () => {
    const echoes = createCodexDispatchEchoes()
    for (const id of ['a', 'b']) {
      echoes.arm(id, 0)
      echoes.expect(id, 'thread', 'start')
    }
    const into = { provider: 'codex' as const, threadId: 'thread', turnId: 'turn-t', ordinal: 0 }
    expect(codexEchoVia(echoes, 'a', into)).toBe('start')
    expect(codexEchoVia(echoes, 'b', into)).toBe('steer')
    // Its first write settles (forgets) the send; Codex echoes the item again on completion, and
    // that write must still record the join if the first one rolled back.
    echoes.settle('b')
    expect(codexEchoVia(echoes, 'b', into)).toBe('steer')
    echoes.settle('a')
    expect(codexEchoVia(echoes, 'a', into)).toBe('start')
  })

  it('keeps a fresh start its own turn, and an explicit steer a join', () => {
    const echoes = createCodexDispatchEchoes()
    echoes.arm('a', 0)
    echoes.expect('a', 'thread', 'start')
    echoes.arm('s', 1)
    echoes.expect('s', 'thread', 'steer', 'turn-1')
    const identity = (turnId: string) => ({
      provider: 'codex' as const,
      threadId: 'thread',
      turnId,
      ordinal: 0
    })
    // A start echoed first into its turn opened it.
    expect(codexEchoVia(echoes, 'a', identity('turn-2'))).toBe('start')
    // A steer is a join wherever it lands, first or not.
    expect(codexEchoVia(echoes, 's', identity('turn-1'))).toBe('steer')
  })

  it('opens its own turn when Codex starts a fresh one', async () => {
    const { echo } = await started('turn-1', 'turn-2')
    expect(echo('turn-2').answeredInTurn).toBeUndefined()
    // With no turn running, a start always opens its own.
    const fresh = await started(null, 'turn-3')
    expect(fresh.echo('turn-3').answeredInTurn).toBeUndefined()
  })
})

it('leaves no turn settings or echo behind after declining an oversized audio batch', async () => {
  for (const active of [null, 'live']) {
    running.turnId = active
    const dispatchEchoes = createCodexDispatchEchoes()
    const writes: string[] = []
    const host = {
      threadId: 'thread',
      options: new Map([['model', 'previous']]),
      appliedTurnOptions: { model: 'audio' },
      dispatchEchoes,
      turnOpenWaits: { wait: async () => {} },
      connection: {
        request: async (method: string) => {
          writes.push(method)
          return { turn: { id: 'live' } }
        }
      }
    }
    const block = { type: 'text' as const, text: '@/a.wav', audioPath: '/a.wav' }
    const send = {
      clientMessageId: 'batch',
      turnOptions: { model: 'audio' },
      body: { ...body, blocks: [block, block] },
      audio: { paths: new Map([['/a.wav', 26 * 1024 * 1024]]), models: new Set(['audio']) }
    }
    await expect(startCodexTurn(host, send)).rejects.toMatchObject({
      outcome: { state: 'rejected' }
    })
    expect(writes).toEqual([])
    expect(dispatchEchoes.settle('batch')).toBe(false)
    expect(host.options.get('model')).toBe('previous')
    expect(host.appliedTurnOptions).toEqual({ model: 'audio' })
    await startCodexTurn(host, { ...send, body: { ...body, blocks: [block] } })
    expect(writes).toEqual([active ? 'turn/steer' : 'turn/start'])
  }
  running.turnId = null
})
