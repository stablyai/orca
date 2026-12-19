import { afterEach, expect, it, vi } from 'vitest'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { queueBatchCompatibility } from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { QUEUE_BATCH_BLOCK_COPY } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { batchRequest } from './structured-agent-session-queue-batch.test-fixture'
import { retryRequest } from './structured-agent-session-writer-retry.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestOperationId,
  hostTestMessage,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { stageTarget } from './structured-agent-session-staged-target.test-fixture'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  await rig?.dispose()
  rig = undefined
})

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

async function queueCodexPick(
  resolveSwitchAccountHome: () => Promise<typeof codexHome>
): Promise<{ current: QueuedMessageTestRig; running: string; messageId: string }> {
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: { isProviderSwitchReleased: () => gate.released, resolveSwitchAccountHome }
  })
  rig = current
  const running = await current.workingSend()
  // The card also carries the outgoing Claude model, which must never reach Codex.
  const queued = await current.send('Run this on Codex', 'queue-if-active', {
    carried: { model: 'claude-opus-4-8' },
    targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
  }).result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('expected the pick to queue')
  }
  return { current, running, messageId: queued.value.queued.messageId }
}

function runtimeFence(current: QueuedMessageTestRig) {
  return current.store.getRecord(SESSION)!.lease.runtimeFence
}

// A non-modelUnavailable open failure on a rested Claude session returns the card for Retry.
async function returnFailedClaudeSend(
  text: string
): Promise<{ current: QueuedMessageTestRig; id: string }> {
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  rig = current
  await current.host.serialize(SESSION, () =>
    current.host.collaboratorsForTests().lifetime.stopAgent(SESSION, {
      cause: 'evict',
      resting: true
    })
  )
  vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(new Error('temporary open failure'))
  const { id } = current.send(text, undefined, {
    carried: { model: 'claude-opus-4-8' },
    fence: runtimeFence(current)
  })
  await eventually(async () => expect(await card(current, id)).toMatchObject({ state: 'returned' }))
  return { current, id }
}

function card(current: QueuedMessageTestRig, messageId: string) {
  return current.host
    .collaboratorsForTests()
    .sessions.get(SESSION)!
    .journal.queuedMessages.get(messageId)
}

async function dividers(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  return page.ok
    ? page.page.items.filter(
        (item) =>
          item.body.kind === 'status' &&
          item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
      )
    : []
}

async function writerRefusal(
  isBotHome: () => boolean,
  onBotHomesChanged?: (listener: () => void) => () => void
) {
  const current = (rig = await createQueuedMessageTestRig({
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    location: {
      executionHostId: 'local',
      workspaceId: 'folder:bot',
      workspaceKind: 'folder',
      wslDistro: null
    },
    hostDeps: {
      isBotHome,
      onBotHomesChanged,
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => ({
        variable: 'CLAUDE_CONFIG_DIR',
        path: '/private-fixture/claude'
      })
    }
  }))
  await current.host.serialize(SESSION, () =>
    current.host
      .collaboratorsForTests()
      .lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(
    new AgentSessionAcquisitionRefusal('busy', 'conversationOpenElsewhere')
  )
  const { id } = current.send('continue', undefined, { fence: runtimeFence(current) })
  await eventually(async () =>
    expect(await card(current, id)).toMatchObject({
      state: 'returned',
      returnedRejection: { kind: 'conversationOpenElsewhere' }
    })
  )
  const published = async () => {
    const result = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!result.ok) {
      throw new Error('History refused')
    }
    return result.page.queuedMessages?.find((message) => message.messageId === id)
  }
  return { current, id, published }
}

it.each(['single', 'first', 'last'] as const)(
  'does not admit an unbound legacy conflict after Bot ownership is lost (%s)',
  async (order) => {
    let botHome = true
    const current = (rig = await createQueuedMessageTestRig({
      restartable: true,
      location: {
        executionHostId: 'local',
        workspaceId: 'folder:bot',
        workspaceKind: 'folder',
        wslDistro: null
      },
      hostDeps: { isBotHome: () => botHome }
    }))
    const running = await current.workingSend()
    const journal = current.journal()
    const id = hostTestOperationId()
    // A pre-upgrade queue row has neither an original destination nor an ordinary-chat witness.
    await journal.queuedMessages.insert({
      messageId: id,
      body: hostTestMessage('old draft'),
      unattended: false,
      deliveryMode: 'queue'
    })
    await journal.markQueueReopen(runtimeFence(current), 'close')
    await current.settleAccepted(running, 'first-turn')
    await current.host.serialize(SESSION, () =>
      current.host
        .collaboratorsForTests()
        .lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(
      new AgentSessionAcquisitionRefusal('busy', 'conversationOpenElsewhere')
    )
    expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: true } })
    await eventually(async () =>
      expect(await card(current, id)).toMatchObject({
        state: 'returned',
        returnedRejection: { kind: 'conversationOpenElsewhere' }
      })
    )
    const other = hostTestOperationId()
    if (order !== 'single') {
      await current.host.serialize(SESSION, async () => {
        const { options, optionsAgent } = (await card(current, id))!
        await journal.queuedMessages.insert({
          messageId: other,
          body: hostTestMessage('ordinary'),
          deliveryMode: 'queue',
          unattended: false,
          options,
          optionsAgent
        })
        if (order === 'last') {
          await journal.queuedMessages.move({ messageId: other, beforeMessageId: id })
        }
        await journal.markQueueReopen(runtimeFence(current), 'close')
      })
    }
    const page = async () => {
      const response = await current.host.history({ sessionId: SESSION, direction: 'tail' })
      if (!response.ok) {
        throw new Error('Missing queue')
      }
      return response.page.queuedMessages ?? []
    }
    const before = await page()
    expect(before.find((c) => c.messageId === id)?.writerRetryBlocked).toBe('missingDestination')
    const op = hostTestOperationId()
    const priorCalls = current.dispatch.mock.calls.length
    botHome = false
    const answer =
      order === 'single'
        ? await current.sendNow(id, op)
        : await batchRequest(
            current,
            {
              revision: before[0]!.batchRevision!,
              messageIds: order === 'first' ? [id, other] : [other, id]
            },
            op
          )()
    expect(answer).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid' }
    })
    expect(await current.submission(op)).toBeUndefined()
    expect(current.dispatch).toHaveBeenCalledTimes(priorCalls)
    expect(await page()).toEqual(before)
    if (order !== 'single') {
      expect(before[0]?.batchBlock).toBe('separate')
    }
  }
)

it('preserves a confirmed ordinary draft when a workspace temporarily becomes a Bot home', async () => {
  let botHome = false
  const { current, id, published } = await writerRefusal(() => botHome)

  const ordinary = await published()
  expect(ordinary).toMatchObject({ state: 'returned', messageId: id })
  expect(ordinary).not.toHaveProperty('writerRetryBlocked')
  expect(ordinary).not.toHaveProperty('nonBotAtAdmission')
  botHome = true
  const protectedCard = await published()
  expect(protectedCard).toMatchObject({ writerRetryBlocked: 'missingDestination' })
  expect(protectedCard).not.toHaveProperty('retryRevision')
  expect(protectedCard).not.toHaveProperty('writerTarget')
  const op = hostTestOperationId()
  expect(await current.sendNow(id, op)).toMatchObject({ ok: false })
  expect(await current.submission(op)).toBeUndefined()
  botHome = false
  expect(await published()).toEqual(ordinary)
  const send = hostTestOperationId()
  expect(await current.sendNow(id, send)).toMatchObject({ ok: true })
  await eventually(async () => expect((await current.submission(send))?.handedOverAt).toBeDefined())
})

it('refreshes a subscribed writer card on Bot loss and restoration without any queue mutation', async () => {
  let botHome = true
  const listeners = new Set<() => void>()
  const { current, id } = await writerRefusal(
    () => botHome,
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  )
  let state = EMPTY_STRUCTURED_AGENT_SESSION
  const visible = () => state.queuedMessages?.find((card) => card.messageId === id)
  const stop = await current.host.subscribe({
    id: 'visible-queue',
    sessionId: SESSION,
    emit: (event) => {
      state = reduceStructuredAgentSession(state, { type: 'event', event })
    }
  })
  try {
    await eventually(() => expect(visible()?.retryRevision).toBeDefined())
    const original = visible()!.retryRevision!
    const revision = current.journal().queuedMessages.revision()
    const press = (expectedRetryRevision: string) => {
      const fields = { messageId: id, expectedRetryRevision }
      return current.host.queuedMessageSend(QUEUED_RIG_CALLER, {
        ...fields,
        envelope: current.envelope(fields, 'agentSession.queuedMessageSend', hostTestOperationId())
      })
    }
    botHome = false
    listeners.forEach((changed) => changed())
    await eventually(() => expect(visible()?.writerRetryBlocked).toBe('destinationUnavailable'))
    expect(visible()).not.toHaveProperty('retryRevision')
    botHome = true
    listeners.forEach((changed) => changed())
    await eventually(() => expect(visible()?.retryRevision).toBeDefined())
    const restored = visible()!.retryRevision!
    expect(restored).not.toEqual(original)
    expect(visible()).not.toHaveProperty('writerRetryBlocked')
    expect(current.journal().queuedMessages.revision()).toBe(revision)
    expect(await press(original)).toMatchObject({ ok: false })
    expect(current.dispatch).not.toHaveBeenCalled()
    expect(await press(restored)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
  } finally {
    stop()
  }
})

it('keeps edited writer drafts bound after Bot ownership is lost and restored', async () => {
  let botHome = true
  const { current, id, published } = await writerRefusal(() => botHome)
  const change = {
    messageId: id,
    expectedBodyFingerprint: (await card(current, id))!.fingerprint,
    text: 'edited before ownership changed'
  }
  expect(
    await current.host.queuedMessageUpdate(QUEUED_RIG_CALLER, {
      ...change,
      envelope: current.envelope(change, 'agentSession.queuedMessageUpdate', hostTestOperationId())
    })
  ).toMatchObject({ ok: true, value: { status: 'updated' } })
  const delayed = await retryRequest(current, id)
  const stale = await retryRequest(current, id)
  botHome = false
  const blocked = await published()
  const op = hostTestOperationId()
  expect(await current.sendNow(id, op)).toMatchObject({ ok: false })
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, delayed)).toMatchObject({
    ok: false
  })
  expect(blocked).toMatchObject({ state: 'returned', writerRetryBlocked: 'destinationUnavailable' })
  expect(blocked).not.toHaveProperty('retryRevision')
  expect(blocked).not.toHaveProperty('writerTarget')
  expect(await current.submission(op)).toBeUndefined()
  expect(await current.submission(delayed.envelope.clientOperationId)).toBeUndefined()
  botHome = true
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, stale)).toMatchObject({
    ok: false
  })
  expect(await current.sendNow(id)).toMatchObject({ ok: false })
  expect(current.dispatch).not.toHaveBeenCalled()
  expect((await card(current, id))?.body.blocks).toEqual([{ type: 'text', text: change.text }])
  const fresh = await retryRequest(current, id)
  expect(fresh.expectedRetryRevision).not.toBe(stale.expectedRetryRevision)
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, fresh)).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await current.submission(fresh.envelope.clientOperationId))?.handedOverAt).toBeDefined()
  )
  botHome = false
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, fresh)).toMatchObject({
    ok: true,
    replayed: true
  })
  expect(current.dispatch).toHaveBeenCalledTimes(1)
})

it('returns the same guarded card without dispatch when Bot ownership changes during startup', async () => {
  let botHome = true
  const { current, id, published } = await writerRefusal(() => botHome)
  const op = hostTestOperationId()
  const release = current.holdNextStart()
  try {
    expect(await current.sendNow(id, op)).toMatchObject({ ok: true })
    expect(await card(current, id)).toMatchObject({ state: 'dispatched', consumedAs: op })
    botHome = false
  } finally {
    release()
  }
  await eventually(async () => {
    const attempt = await current.submission(op)
    expect(attempt?.dispatchState === 'rejected' || attempt?.handedOverAt !== undefined).toBe(true)
  })
  expect(await current.submission(op)).toMatchObject({
    dispatchState: 'rejected',
    rejection: { neverReachedAgent: true }
  })
  expect((await current.submission(op))?.handedOverAt).toBeUndefined()
  expect(current.dispatch).not.toHaveBeenCalled()
  expect(await current.drafts()).toEqual([{ messageId: id, state: 'returned' }])
  expect(await published()).toMatchObject({ writerRetryBlocked: 'destinationUnavailable' })
  expect(await current.sendNow(id)).toMatchObject({ ok: false })
  botHome = true
  const fresh = await retryRequest(current, id)
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, fresh)).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await current.submission(fresh.envelope.clientOperationId))?.handedOverAt).toBeDefined()
  )
  expect(current.dispatch).toHaveBeenCalledTimes(1)
})

it.each([true, false])(
  'keeps a versioned writer draft out of Send all (still a Bot home: %s)',
  async (retained) => {
    let botHome = true
    const { current, id, published } = await writerRefusal(() => botHome)
    const journal = current.journal()
    const { options, optionsAgent } = (await card(current, id))!
    await current.host.serialize(SESSION, async () => {
      await journal.queuedMessages.insert({
        messageId: hostTestOperationId(),
        body: hostTestMessage('waiting'),
        deliveryMode: 'queue',
        unattended: false,
        options,
        optionsAgent
      })
      await journal.markQueueReopen(runtimeFence(current), 'close')
    })
    const result = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!result.ok) {
      throw new Error('History refused')
    }
    const cards = result.page.queuedMessages ?? []
    expect(cards).toHaveLength(2)
    expect(cards.find((entry) => entry.messageId === id)?.retryRevision).toBeDefined()
    expect(cards[0]!.batchBlock).toBe('separate')
    const batch = {
      revision: cards[0]!.batchRevision!,
      messageIds: cards.map((entry) => entry.messageId)
    }
    const op = hostTestOperationId()
    botHome = retained
    expect(await batchRequest(current, batch, op)()).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', message: QUEUE_BATCH_BLOCK_COPY.separate }
    })
    expect(await current.submission(op)).toBeUndefined()
    expect(current.dispatch).not.toHaveBeenCalled()
    const observed = await published()
    expect(observed?.batchBlock).toBe('separate')
    if (!retained) {
      expect(observed?.writerRetryBlocked).toBe('destinationUnavailable')
      expect(observed).not.toHaveProperty('retryRevision')
    }
  }
)

it('does not consume a bound writer card as an ordinary journal submission', async () => {
  const { current, id } = await writerRefusal(() => true)
  const draft = (await card(current, id))!
  const op = hostTestOperationId()
  await expect(
    current.journal().appendSubmission(
      {
        clientMessageId: op,
        origin: 'client',
        body: draft.body,
        payloadFingerprint: draft.fingerprint,
        fence: runtimeFence(current),
        handoverRecorded: true
      },
      { messageId: id, expect: 'returned' }
    )
  ).rejects.toMatchObject({ refusal: { code: 'agent_session_operation_invalid' } })
  expect(await current.submission(op)).toBeUndefined()
  expect(await current.drafts()).toEqual([{ messageId: id, state: 'returned' }])
})

it.each(['host', 'permission', 'provider', 'already enqueued'] as const)(
  'requires host proof of no enqueue before retrying a prepared handover (%s)',
  async (source) => {
    let botHome = true
    let enqueues = 0
    const { current, id, published } = await writerRefusal(() => botHome)
    let changed = false
    if (source === 'permission') {
      const read = current.store.getRecord.bind(current.store)
      vi.spyOn(current.store, 'getRecord').mockImplementation((key) => {
        const record = read(key)
        return changed && key === SESSION && record
          ? { ...record, permissionMode: record.permissionMode === 'ask' ? 'auto' : 'ask' }
          : record
      })
    }
    current.dispatch.mockImplementationOnce(async ({ admitFreshInput, signal }) => {
      const enqueue = () => {
        enqueues++
        return { kind: 'sent' as const, response: Promise.resolve() }
      }
      if (source === 'already enqueued') {
        await admitFreshInput!(enqueue, signal, 'steer')
      }
      if (source !== 'provider') {
        if (source === 'permission') {
          changed = true
        } else {
          botHome = false
        }
        await admitFreshInput!(enqueue, signal, 'steer')
        throw new Error('detached retry reached the provider')
      }
      return {
        state: 'rejected' as const,
        ...agentSessionFailureWords(
          agentSessionFailureFact('accountSwitchInProgress', { neverReachedAgent: true }),
          { surface: 'rejection' }
        )
      }
    })
    const op = hostTestOperationId()
    expect(await current.sendNow(id, op)).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await current.submission(op))?.dispatchState).toBe('rejected')
    )
    expect((await current.submission(op))?.handedOverAt).toBeDefined()
    expect(enqueues).toBe(source === 'already enqueued' ? 1 : 0)
    if (source === 'already enqueued') {
      const refusal = (await current.submission(op))?.rejection
      expect(refusal).toMatchObject({ kind: 'accountSwitchInProgress' })
      expect(refusal).not.toHaveProperty('neverReachedAgent')
    }
    if (!botHome) {
      expect(await published()).toMatchObject({ writerRetryBlocked: 'destinationUnavailable' })
    }
    changed = false
    botHome = true
    const fresh = await retryRequest(current, id)
    const result = await current.host.queuedMessageSend(QUEUED_RIG_CALLER, fresh)
    if (source === 'host' || source === 'permission') {
      expect(result).toMatchObject({ ok: true })
      await eventually(async () =>
        expect(
          (await current.submission(fresh.envelope.clientOperationId))?.handedOverAt
        ).toBeDefined()
      )
    } else {
      expect(result).toMatchObject({ ok: false })
      expect(await current.submission(fresh.envelope.clientOperationId)).toBeUndefined()
      expect(current.dispatch).toHaveBeenCalledTimes(1)
    }
  }
)

it('pins a Bot writer retry to Codex and replays the original handoff after a double send', async () => {
  const { current, id } = await writerRefusal(() => true)
  expect(await stageTarget(current, { agent: 'claude' })).toMatchObject({ ok: true })
  expect(await current.sendNow(id)).toMatchObject({ ok: false })
  expect((await card(current, id))?.state).toBe('returned')
  expect(await stageTarget(current, null)).toMatchObject({ ok: true })
  const operation = hostTestOperationId()
  const [first, second] = await Promise.all([current.sendNow(id, operation), current.sendNow(id)])
  expect(first).toMatchObject({ ok: true })
  expect(second).toMatchObject({ ok: true })
  const attempts = (await current.journal().reads.input({ kind: 'linked-to', messageId: id }))
    .submissions
  expect(attempts).toHaveLength(1)
  expect(await card(current, id)).toMatchObject({
    state: 'dispatched',
    consumedAs: attempts[0]!.clientMessageId
  })
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  const sent = attempts[0]!.clientMessageId
  await eventually(async () => expect((await current.submission(sent))?.handedOverAt).toBeDefined())
  await current.settleAccepted(sent, 'accepted-retry')
  await current.crashRestartHostFromDisk()
  expect(await current.sendNow(id, operation)).toMatchObject({
    ok: true,
    replayed: true,
    value: { clientMessageId: sent }
  })
  expect(await current.drafts()).toEqual([])
  expect(
    (await current.journal().reads.input({ kind: 'linked-to', messageId: id })).submissions
  ).toMatchObject([{ clientMessageId: sent, dispatchState: 'accepted' }])
})

it('retries a held pick on its own agent, switching first', async () => {
  let signedIn = false
  const { current, running, messageId } = await queueCodexPick(async () => {
    if (!signedIn) {
      throw new Error('not signed in')
    }
    return codexHome
  })
  await current.settleAccepted(running, 'running')
  await eventually(async () =>
    expect(await card(current, messageId)).toMatchObject({
      state: 'returned'
    })
  )
  const before = current.dispatch.mock.calls.length

  signedIn = true
  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(await dividers(current)).toHaveLength(1)
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')
})

it('never steers a pick into the running turn; it switches once the turn ends', async () => {
  const { current, running, messageId } = await queueCodexPick(async () => codexHome)
  const before = current.dispatch.mock.calls.length

  expect(await current.sendNow(messageId)).toMatchObject({
    ok: true,
    value: { queued: { messageId } }
  })
  expect(await card(current, messageId)).toMatchObject({ deliveryMode: 'queue', state: 'waiting' })
  expect(current.dispatch.mock.calls).toHaveLength(before)

  await current.settleAccepted(running, 'running')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
})

it('splits Send all where the target agent changes', () => {
  const row = (targetSelection?: { agent: string }) => ({
    body: {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'hi' }]
    },
    holdReason: null,
    queuedAt: null,
    ...(targetSelection ? { targetSelection } : {})
  })
  const r1 = row()
  const r2 = row({ agent: 'claude' })
  const r3 = row({ agent: 'codex' })
  expect(queueBatchCompatibility([r1, r2], 'claude', true)).toMatchObject({
    runs: [{ cards: [r1, r2], options: null }]
  })
  expect(queueBatchCompatibility([r1, r3], 'claude', true)).toMatchObject({
    runs: [
      { cards: [r1], options: null },
      { cards: [r3], options: null, targetSelection: { agent: 'codex' } }
    ]
  })
  // Unreleased, picks are ignored, so Send all batches into one run exactly as before.
  expect(queueBatchCompatibility([r1, r3], 'claude', false)).toMatchObject({
    runs: [{ cards: [r1, r3], options: null }]
  })
})

it('sends a saved picked card now with its own options once switching is off, as before picks', async () => {
  const { current, running, messageId } = await queueCodexPick(async () => {
    throw new Error('not signed in')
  })
  await current.settleAccepted(running, 'running')
  await eventually(async () =>
    expect(await card(current, messageId)).toMatchObject({
      state: 'returned'
    })
  )
  const before = current.dispatch.mock.calls.length

  gate.released = false
  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('claude-opus-4-8')
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
})

it('uses the newly switched provider and model when retrying a returned Claude card after switching to Codex', async () => {
  const { current, id } = await returnFailedClaudeSend('Retry me on Codex')

  // Switch from Claude to Codex in the composer (stages targetSelection on the session), then Retry.
  const staged = await stageTarget(current, { agent: 'codex', options: { model: 'gpt-6.2-sol' } })
  expect(staged).toMatchObject({ ok: true })

  const before = current.dispatch.mock.calls.length
  expect(await current.sendNow(id)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')
})

it('uses the newly selected same-provider model when retrying a returned card after a non-modelUnavailable failure', async () => {
  const { current, id } = await returnFailedClaudeSend('Retry me on Sonnet')

  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: runtimeFence(current),
    options: { model: 'claude-sonnet-5-5' },
    now: NOW + 1_000
  })

  const before = current.dispatch.mock.calls.length
  expect(await current.sendNow(id)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('claude-sonnet-5-5')
})

it('refuses retrying a returned Codex card after a model switch while a turn is active instead of returning a no-op queued receipt', async () => {
  const current = await createQueuedMessageTestRig({
    restartable: true,
    hostDeps: { isProviderSwitchReleased: () => gate.released }
  })
  rig = current

  // Create a returned Codex card, then start an active turn on the old model and switch the session model.
  const first = await current.workingSend({ carried: { model: 'gpt-6.2-sol' } })
  const queuedCard = await current.send('Returned Codex card', 'queue-if-active', {
    carried: { model: 'gpt-6.2-sol' },
    targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
  }).result
  if (!queuedCard.ok || !('queued' in queuedCard.value)) {
    throw new Error('expected the Codex card to queue')
  }
  const returnedId = queuedCard.value.queued.messageId
  await current.host
    .collaboratorsForTests()
    .sessions.get(SESSION)!
    .journal.queuedMessages.returnStopped([returnedId])
  expect(await card(current, returnedId)).toMatchObject({ state: 'returned' })

  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: runtimeFence(current),
    options: { model: 'gpt-6.3-luna' },
    now: NOW + 1_000
  })

  // While the old-model turn is still active, retrying the returned card on the new model must refuse cleanly.
  expect(await current.sendNow(returnedId)).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      message: 'Send this message again once the current turn ends.'
    }
  })

  // Once the active turn ends, retrying succeeds and dispatches with the switched model.
  const before = current.dispatch.mock.calls.length
  await current.settleAccepted(first, 'running')
  expect(await current.sendNow(returnedId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.3-luna')
})
