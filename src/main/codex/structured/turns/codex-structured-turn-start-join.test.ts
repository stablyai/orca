// A turn/start Codex steers into a turn already running joins that turn, which another send opened:
// its echo there records the join, as a steer's does, so whom the turn answered (and who typed in
// it) includes it. A start that opens its own fresh turn records no join.
import { describe, expect, it, vi } from 'vitest'
import {
  commitInputDecision,
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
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
    admit: StructuredAgentSessionAdmitFreshInput | undefined,
    write: (permission: Record<string, unknown>) => { response: Promise<unknown> }
  ) => {
    if (!admit) {
      return write({}).response
    }
    const admission = await admit(() => ({ kind: 'write', send: () => write({}).response }))
    if (admission.kind !== 'sent') {
      throw new Error(`unexpected admission: ${admission.kind}`)
    }
    return admission.response
  }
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

describe('a turn/start written while a turn runs', () => {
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
})

describe('Codex pre-turn CLI version guard', () => {
  const versionHost = (
    overrides: Partial<Parameters<typeof startCodexTurn>[0]> = {},
    initialOptions: [string, string][] = [['model', 'gpt-5']]
  ) => {
    running.turnId = null
    const dispatchEchoes = createCodexDispatchEchoes()
    const request = vi.fn(async () => ({ turn: { id: 'turn-1' } }))
    const host = {
      threadId: 'thread',
      modelProvider: 'openai',
      modelProviderDefaultEndpoint: true,
      launchedCli: { runningVersion: '0.172.0', owner: 'own' as const },
      permissions: {
        acquiredMode: 'ask' as const,
        launchSandboxIntact: true,
        cwd: '/work'
      },
      options: new Map<string, string>(initialOptions),
      dispatchEchoes,
      connection: { request },
      ...overrides
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startCodexTurn reads only these host fields here.
    const codexHost = host as unknown as Parameters<typeof startCodexTurn>[0]
    return { host: codexHost, request, dispatchEchoes }
  }

  it('rejects before owner.claim and state mutation when the running Codex CLI is too old', async () => {
    const { host, request, dispatchEchoes } = versionHost()
    const claim = vi.fn(async () => {})
    const admitFreshInput: StructuredAgentSessionAdmitFreshInput = async (decide) => {
      const decision = decide('ask', false, body)
      if (decision.kind !== 'write') {
        return decision
      }
      await claim()
      return commitInputDecision(decision)
    }
    const caught = await startCodexTurn(host, {
      clientMessageId: 'msg-1',
      body,
      requestedAt: 1,
      turnOptions: { model: 'gpt-6.3-astra' },
      admitFreshInput
    }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    if (!(caught instanceof StructuredAgentSessionInputNotAdmitted)) {
      throw new Error('expected StructuredAgentSessionInputNotAdmitted')
    }
    expect(caught.outcome).toMatchObject({
      state: 'rejected',
      returnCard: true,
      rejection: {
        kind: 'modelUnavailable',
        neverReachedAgent: true,
        cliTooOld: {
          model: 'GPT-6.3 Astra',
          agent: 'codex',
          minVersion: '0.177.0',
          cliVersion: '0.172.0'
        }
      }
    })
    expect(claim).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    expect(host.options.get('model')).toBe('gpt-5')
    expect(host.permissions?.launchSandboxIntact).toBe(true)
    expect(dispatchEchoes.arm('msg-1', 2)).toBe(true)
  })

  it.each(['orca', 'unknown'] as const)(
    'omits agent and version fields from cliTooOld when launchedCli owner is %s',
    async (owner) => {
      const { host, request } = versionHost({
        launchedCli: { runningVersion: '0.172.0', owner }
      })
      const caught = await startCodexTurn(host, {
        clientMessageId: `msg-${owner}`,
        body,
        requestedAt: 1,
        turnOptions: { model: 'gpt-6.3-astra' }
      }).catch((error: unknown) => error)

      expect(caught).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
      if (!(caught instanceof StructuredAgentSessionInputNotAdmitted)) {
        throw new Error('expected StructuredAgentSessionInputNotAdmitted')
      }
      expect(caught.outcome?.returnCard).toBe(true)
      expect(caught.outcome?.rejection?.cliTooOld).toEqual({ model: 'GPT-6.3 Astra' })
      expect(request).not.toHaveBeenCalled()
    }
  )

  it.each(['0.177.0', '0.180.0'])('allows turn/start when running Codex CLI is %s', async (ver) => {
    const { host, request } = versionHost({
      launchedCli: { runningVersion: ver, owner: 'own' }
    })
    await expect(
      startCodexTurn(host, {
        clientMessageId: `msg-${ver}`,
        body,
        requestedAt: 1,
        turnOptions: { model: 'gpt-6.3-astra' }
      })
    ).resolves.toMatchObject({ turnId: 'turn-1', via: 'start' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['unconfirmed endpoint', { modelProviderDefaultEndpoint: undefined }, 'gpt-6.3-astra'],
    ['custom OpenAI endpoint', { modelProviderDefaultEndpoint: false }, 'gpt-6.3-astra'],
    ['custom model provider', { modelProvider: 'custom' }, 'gpt-6.3-astra'],
    ['local model catalog override', { usesLocalModelCatalog: true }, 'gpt-6.3-astra'],
    [
      'provider-prefixed model',
      { selectedModelProvider: 'local' },
      'codex-provider:local/gpt-6.3-astra'
    ]
  ])('fails open for %s', async (_label, overrides, model) => {
    const { host, request } = versionHost(overrides)
    await expect(
      startCodexTurn(host, {
        clientMessageId: `msg-${model}`,
        body,
        requestedAt: 1,
        turnOptions: { model }
      })
    ).resolves.toMatchObject({ turnId: 'turn-1', via: 'start' })
    expect(request).toHaveBeenCalledTimes(1)
  })
})
