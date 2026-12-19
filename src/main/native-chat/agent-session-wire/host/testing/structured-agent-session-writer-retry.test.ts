import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as sessionId,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { retryRequest } from './structured-agent-session-writer-retry.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function returned(sharedHome = false) {
  let account = 'A'
  let nextHome: string | undefined
  const home = () => ({
    variable: 'CODEX_HOME',
    path: sharedHome ? '/fixture/shared' : `/fixture/${account}`
  })
  const current = await createQueuedMessageTestRig({
    restartable: true,
    location: {
      executionHostId: 'local',
      workspaceId: 'folder:bot',
      workspaceKind: 'folder',
      wslDistro: null
    },
    attach: { accountHome: home() },
    acquiredAccountHome: home,
    accountKey: () => account,
    hostDeps: {
      isBotHome: () => true,
      launchAccountHome: async () => (nextHome ? { ...home(), path: nextHome } : home())
    }
  })
  rig = current
  await current.host.serialize(sessionId, () =>
    current.host
      .collaboratorsForTests()
      .lifetime.stopAgent(sessionId, { cause: 'evict', resting: true })
  )
  vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(
    new AgentSessionAcquisitionRefusal('busy', 'conversationOpenElsewhere')
  )
  const { id } = current.send('original')
  const card = () => current.journal().queuedMessages.get(id)
  await eventually(async () =>
    expect(await card()).toMatchObject({
      state: 'returned',
      returnedRejection: { kind: 'conversationOpenElsewhere' }
    })
  )
  const initial = current.store.getRecord(sessionId)!
  const read = current.store.getRecord.bind(current.store)
  vi.spyOn(current.store, 'getRecord').mockImplementation((key) => {
    const r = read(key)
    if (!r || key !== sessionId) {
      return r
    }
    return {
      ...r,
      launchedAccount: {
        fence: r.lease.runtimeFence,
        accountHome: home(),
        route: 'managed',
        accountId: account
      }
    }
  })
  const switchAccount = () => {
    account = 'B'
    expect(current.store.getRecord(sessionId)?.providerHandleChain.at(-1)?.handle.nativeId).toBe(
      initial.providerHandleChain.at(-1)?.handle.nativeId
    )
  }
  return {
    current,
    id,
    card,
    switchAccount,
    selectNextHome: (path: string) => {
      nextHome = path
    },
    restore: () => {
      account = 'A'
    }
  }
}

async function queueBehindTurn() {
  const current = await createQueuedMessageTestRig({
    restartable: true,
    // Two failed starts need distinct generations for the journal's once-per-start settlement.
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => ({
        ...(await adapter.acquire(input)),
        acquisitionGeneration: `queued-start-${input.fence}`
      })
    }),
    location: {
      executionHostId: 'local',
      workspaceId: 'folder:bot',
      workspaceKind: 'folder',
      wslDistro: null
    },
    hostDeps: { isBotHome: () => true }
  })
  rig = current
  const running = await current.workingSend()
  const { id, result } = current.send('queued first', 'queue-if-active')
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  const card = () => current.journal().queuedMessages.get(id)
  return { current, running, id, card }
}

it('keeps an already handed-over queue attempt blocked even with a writer refusal', async () => {
  const { current, running, id, card } = await queueBehindTurn()
  current.dispatch.mockResolvedValueOnce({
    state: 'rejected' as const,
    ...agentSessionFailureWords(
      agentSessionFailureFact('conversationOpenElsewhere', { neverReachedAgent: true }),
      { surface: 'rejection' }
    )
  })
  await current.settleAccepted(running, 'first-turn')
  await eventually(async () => expect((await card())?.state).toBe('returned'))
  expect((await current.handoff(id))?.handedOverAt).toBeDefined()
  const op = hostTestOperationId()
  expect(await current.sendNow(id, op)).toMatchObject({ ok: false })
  expect(await current.submission(op)).toBeUndefined()
  expect(
    await current.host.queuedMessageSend(QUEUED_RIG_CALLER, await retryRequest(current, id))
  ).toMatchObject({ ok: false })
})

it('lets an older client retry a queued writer refusal until the first edit', async () => {
  const { current, running, id, card } = await queueBehindTurn()
  await current
    .journal()
    .markQueueReopen(current.store.getConversation(sessionId)!.currentFence, 'close')
  await current.settleAccepted(running, 'first-turn')
  await current.host.serialize(sessionId, () =>
    current.host
      .collaboratorsForTests()
      .lifetime.stopAgent(sessionId, { cause: 'evict', resting: true })
  )
  const busy = new AgentSessionAcquisitionRefusal('busy', 'conversationOpenElsewhere')
  vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(busy).mockRejectedValueOnce(busy)
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: true } })
  await eventually(async () =>
    expect(await card()).toMatchObject({
      state: 'returned',
      returnedRejection: { kind: 'conversationOpenElsewhere' }
    })
  )
  expect((await current.handoff(id))?.handedOverAt).toBeUndefined()
  const op = hostTestOperationId()
  expect(await current.sendNow(id, op)).toMatchObject({ ok: true, value: { clientMessageId: op } })
  await eventually(async () =>
    expect(await card()).toMatchObject({ state: 'returned', consumedAs: op })
  )
  const edit = {
    messageId: id,
    expectedBodyFingerprint: (await card())!.fingerprint,
    text: 'new text'
  }
  expect(
    await current.host.queuedMessageUpdate(QUEUED_RIG_CALLER, {
      ...edit,
      envelope: current.envelope(edit, 'agentSession.queuedMessageUpdate', hostTestOperationId())
    })
  ).toMatchObject({ ok: true, value: { status: 'updated' } })
  const stale = hostTestOperationId()
  expect(await current.sendNow(id, stale)).toMatchObject({ ok: false })
  expect(await current.submission(stale)).toBeUndefined()
  const confirmed = hostTestOperationId()
  expect(
    await current.host.queuedMessageSend(
      QUEUED_RIG_CALLER,
      await retryRequest(current, id, confirmed)
    )
  ).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await current.submission(confirmed))?.handedOverAt).toBeDefined()
  )
})

it.each(['versioned', 'id-only'])(
  'allows a fresh %s Retry when a pre-handover crash advances the lease',
  async (client) => {
    const { current, id, card, selectNextHome } = await returned()
    const first = await retryRequest(current, id)
    const oldOp = first.envelope.clientOperationId
    const delayed = await retryRequest(current, id)
    const release = current.holdNextStart()
    try {
      expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, first)).toMatchObject({
        ok: true
      })
      expect(await card()).toMatchObject({ state: 'dispatched', consumedAs: oldOp })
      await eventually(() =>
        expect(current.store.getRecord(sessionId)?.lease.claimStatus).toBe('reserved')
      )
      expect((await current.submission(oldOp))?.handedOverAt).toBeUndefined()
      await current.crashRestartHostFromDisk()
    } finally {
      release()
    }
    await current.host.history({ sessionId, direction: 'tail' })
    await eventually(async () =>
      expect(await card()).toMatchObject({
        state: 'returned',
        returnedRejection: { kind: 'conversationOpenElsewhere' }
      })
    )
    const interrupted = await current.submission(oldOp)
    expect(interrupted).toMatchObject({
      dispatchState: 'rejected',
      recovered: true,
      rejection: { kind: 'hostRestarted' }
    })
    expect(interrupted?.handedOverAt).toBeUndefined()
    await current.host.reconcileRestartLeases()
    const fence = current.store.getRecord(sessionId)!.lease.runtimeFence
    expect(fence).toBeGreaterThan(interrupted!.fence)
    const attempts = () => current.journal().reads.input({ kind: 'linked-to', messageId: id })
    expect(
      await current.journal().reads.queue({
        kind: 'next-input-card',
        automatic: true,
        steer: false,
        now: HOST_TEST_NOW,
        facts: current.journal().queuedMessages.facts()
      })
    ).toMatchObject({ kind: 'next-input-card', card: null })
    delayed.envelope.expectedRuntimeFence = fence
    expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, delayed)).toMatchObject({
      ok: false
    })
    selectNextHome('/fixture/B')
    expect(
      await current.host.queuedMessageSend(QUEUED_RIG_CALLER, await retryRequest(current, id))
    ).toMatchObject({ ok: false })
    expect((await attempts()).submissions).toHaveLength(1)
    selectNextHome('/fixture/A')
    const fresh = await retryRequest(current, id)
    expect(fresh.expectedRetryRevision).not.toBe(first.expectedRetryRevision)
    expect(fresh.envelope.clientOperationId).not.toBe(oldOp)
    fresh.envelope.expectedRuntimeFence = fence
    const send = () =>
      client === 'versioned'
        ? current.host.queuedMessageSend(QUEUED_RIG_CALLER, fresh)
        : current.sendNow(id, fresh.envelope.clientOperationId)
    const result = await send()
    expect(result).toMatchObject({
      ok: true,
      value: { clientMessageId: fresh.envelope.clientOperationId }
    })
    await eventually(async () =>
      expect(
        (await current.submission(fresh.envelope.clientOperationId))?.handedOverAt
      ).toBeDefined()
    )
    expect(await send()).toMatchObject({ ok: true, replayed: true })
    expect((await attempts()).submissions).toHaveLength(2)
    expect((await current.submission(oldOp))?.handedOverAt).toBeUndefined()
  }
)

it('does not let an ID-only request confirm an edited card through a crash', async () => {
  const { current, id, card } = await returned()
  const update = {
    messageId: id,
    text: 'changed',
    expectedBodyFingerprint: (await card())!.fingerprint
  }
  expect(
    await current.host.queuedMessageUpdate(QUEUED_RIG_CALLER, {
      ...update,
      envelope: current.envelope(update, 'agentSession.queuedMessageUpdate', hostTestOperationId())
    })
  ).toMatchObject({ ok: true, value: { status: 'updated' } })
  const first = await retryRequest(current, id)
  const release = current.holdNextStart()
  try {
    expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, first)).toMatchObject({
      ok: true
    })
    expect(
      (await current.submission(first.envelope.clientOperationId))?.handedOverAt
    ).toBeUndefined()
    await current.crashRestartHostFromDisk()
  } finally {
    release()
  }
  const fresh = await retryRequest(current, id)
  const delayed = hostTestOperationId()
  expect(await current.sendNow(id, delayed)).toMatchObject({ ok: false })
  expect(await current.submission(delayed)).toBeUndefined()
  expect(await card()).toMatchObject({
    state: 'returned',
    body: { blocks: [{ type: 'text', text: 'changed' }] }
  })
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, fresh)).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await current.submission(fresh.envelope.clientOperationId))?.handedOverAt).toBeDefined()
  )
})

it('invalidates the old window after another editor saved and released the same card', async () => {
  const { current, id, card } = await returned()
  const original = await card()
  const stale = await retryRequest(current, id)
  const op = hostTestOperationId()
  const fields = { messageId: id }
  const envelope = current.envelope(fields, 'agentSession.queuedMessageSend', op)
  const editor = { callerKey: 'client-2' }
  const lease = { sessionId, messageId: id, editId: hostTestOperationId() }
  const expectedBodyFingerprint = original!.fingerprint
  expect(
    await current.host.queuedMessageEditHold(editor, {
      ...lease,
      action: 'acquire',
      expectedBodyFingerprint
    })
  ).toMatchObject({ status: 'held' })
  const update = { messageId: id, text: 'changed', expectedBodyFingerprint }
  expect(
    await current.host.queuedMessageUpdate(editor, {
      ...update,
      envelope: current.envelope(update, 'agentSession.queuedMessageUpdate', hostTestOperationId())
    })
  ).toMatchObject({ ok: true, value: { status: 'updated' } })
  await current.host.queuedMessageEditHold(editor, { ...lease, action: 'release' })
  expect(await current.journal().queuedMessages.editHeld(id)).toBe(false)
  const result = await current.host.queuedMessageSend(QUEUED_RIG_CALLER, { envelope, ...fields })
  expect(result).toMatchObject({ ok: false, refusal: { code: 'agent_session_operation_invalid' } })
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, stale)).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid' }
  })
  expect((await card())?.state).toBe('returned')
  expect(await current.submission(op)).toBeUndefined()
  expect(await current.submission(stale.envelope.clientOperationId)).toBeUndefined()
  expect(
    (await current.journal().reads.input({ kind: 'linked-to', messageId: id })).submissions
  ).toEqual([])
  expect((await card())?.body.blocks).toEqual([{ type: 'text', text: 'changed' }])
  const fresh = await retryRequest(current, id)
  expect(fresh.expectedRetryRevision).not.toBe(stale.expectedRetryRevision)
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, fresh)).toMatchObject({ ok: true })
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, fresh)).toMatchObject({
    ok: true,
    replayed: true
  })
  const changedFields = { messageId: id, expectedRetryRevision: stale.expectedRetryRevision }
  expect(
    await current.host.queuedMessageSend(QUEUED_RIG_CALLER, {
      ...changedFields,
      envelope: current.envelope(
        changedFields,
        'agentSession.queuedMessageSend',
        fresh.envelope.clientOperationId
      )
    })
  ).toMatchObject({ ok: false })
  expect(
    (await current.journal().reads.input({ kind: 'linked-to', messageId: id })).submissions
  ).toHaveLength(1)
})

it('expires a retry even when a move restores both the original order and body', async () => {
  const { current, id, card } = await returned()
  const queue = current.journal().queuedMessages
  const waiting = hostTestOperationId()
  await queue.insert({
    messageId: waiting,
    body: hostTestMessage('next'),
    deliveryMode: 'queue',
    unattended: false,
    holdReason: 'provider_switch'
  })
  const stale = await retryRequest(current, id)
  expect(await queue.move({ messageId: id, afterMessageId: waiting })).toMatchObject({
    status: 'moved'
  })
  expect(await queue.move({ messageId: id, beforeMessageId: waiting })).toMatchObject({
    status: 'moved'
  })
  const fresh = await retryRequest(current, id)
  expect(fresh.expectedRetryRevision).not.toEqual(stale.expectedRetryRevision)
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, stale)).toMatchObject({
    ok: false
  })
  expect(await current.submission(stale.envelope.clientOperationId)).toBeUndefined()
  expect(await card()).toMatchObject({
    state: 'returned',
    body: { blocks: [{ type: 'text', text: 'original' }] }
  })
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, fresh)).toMatchObject({ ok: true })
})

it('rejects a different next launch home even before the last launched account changes', async () => {
  const { current, id, card, selectNextHome } = await returned()
  const request = await retryRequest(current, id)
  selectNextHome('/fixture/B')
  expect(current.store.getRecord(sessionId)?.launchedAccount?.accountId).toBe('A')
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, request)).toMatchObject({
    ok: false
  })
  expect(await current.submission(request.envelope.clientOperationId)).toBeUndefined()
  expect((await card())?.state).toBe('returned')
})

it.each([false, true])(
  'rejects a different account before consuming a text-only card on the same thread (shared home %s)',
  async (sharedHome) => {
    const { current, id, card, switchAccount, restore } = await returned(sharedHome)
    const op = hostTestOperationId()
    const request = await retryRequest(current, id, op)
    switchAccount()
    const result = await current.host.queuedMessageSend(QUEUED_RIG_CALLER, request)
    expect({
      ok: result.ok,
      state: (await card())?.state,
      submission: (await current.submission(op))?.dispatchState
    }).toEqual({ ok: false, state: 'returned', submission: undefined })
    restore()
    const confirmed = await retryRequest(current, id)
    expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, confirmed)).toMatchObject({
      ok: true
    })
    await eventually(async () =>
      expect(
        (await current.submission(confirmed.envelope.clientOperationId))?.handedOverAt
      ).toBeDefined()
    )
  }
)

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true]
])(
  'recovers an unsent retry only on its original account (shared home %s, ID only %s)',
  async (sharedHome, idOnly) => {
    const { current, id, card, switchAccount, restore } = await returned(sharedHome)
    const op = hostTestOperationId()
    const request = idOnly ? null : await retryRequest(current, id, op)
    const release = current.holdNextStart()
    try {
      const send = request
        ? current.host.queuedMessageSend(QUEUED_RIG_CALLER, request)
        : current.sendNow(id, op)
      expect(await send).toMatchObject({
        ok: true
      })
      expect(await card()).toMatchObject({ state: 'dispatched', consumedAs: op })
      expect((await current.submission(op))?.handedOverAt).toBeUndefined()
      switchAccount()
    } finally {
      release()
    }
    await eventually(async () => {
      const s = await current.submission(op)
      expect(s?.handedOverAt !== undefined || s?.dispatchState === 'rejected').toBe(true)
    })
    const s = await current.submission(op)
    expect(s?.rejection).toMatchObject({ kind: 'accountSwitchInProgress', neverReachedAgent: true })
    expect({
      state: (await card())?.state,
      handed: s?.handedOverAt !== undefined,
      outcome: s?.dispatchState,
      dispatched: current.dispatch.mock.calls.filter(([m]) => m.clientMessageId === op).length
    }).toEqual({ state: 'returned', handed: false, outcome: 'rejected', dispatched: 0 })
    expect(
      await current.host.queuedMessageSend(QUEUED_RIG_CALLER, await retryRequest(current, id))
    ).toMatchObject({ ok: false })
    expect(await current.drafts()).toEqual([{ messageId: id, state: 'returned' }])
    const wrongAccount = hostTestOperationId()
    expect(await current.sendNow(id, wrongAccount)).toMatchObject({ ok: false })
    expect(await current.submission(wrongAccount)).toBeUndefined()
    restore()
    const next = hostTestOperationId()
    const confirmed = idOnly ? null : await retryRequest(current, id, next)
    const send = confirmed
      ? current.host.queuedMessageSend(QUEUED_RIG_CALLER, confirmed)
      : current.sendNow(id, next)
    expect(await send).toMatchObject({
      ok: true
    })
    await eventually(async () =>
      expect((await current.submission(next))?.handedOverAt).toBeDefined()
    )
    expect((await current.submission(op))?.handedOverAt).toBeUndefined()
    expect(
      (await current.journal().reads.input({ kind: 'linked-to', messageId: id })).submissions
    ).toHaveLength(2)
  }
)

it('keeps the original account and retry revision after a later failed provider start', async () => {
  const { current, id, card, switchAccount, restore } = await returned()
  const op = hostTestOperationId()
  const first = await retryRequest(current, id, op)
  current.failNextStart(new Error('Provider could not restart'))
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, first)).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(await card()).toMatchObject({
      state: 'returned',
      consumedAs: op,
      returnedRejection: { kind: 'restartFailed' }
    })
  )
  expect((await current.submission(op))?.handedOverAt).toBeUndefined()

  switchAccount()
  const wrong = hostTestOperationId()
  expect(await current.sendNow(id, wrong)).toMatchObject({ ok: false })
  expect(await current.submission(wrong)).toBeUndefined()
  const changed = await retryRequest(current, id)
  expect(changed.expectedRetryRevision).not.toBe(first.expectedRetryRevision)
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, changed)).toMatchObject({
    ok: false
  })
  expect(await current.submission(changed.envelope.clientOperationId)).toBeUndefined()

  restore()
  const next = hostTestOperationId()
  expect(await current.sendNow(id, next)).toMatchObject({ ok: true })
  await eventually(async () => expect((await current.submission(next))?.handedOverAt).toBeDefined())
  expect((await current.submission(op))?.handedOverAt).toBeUndefined()
})

async function closeWithWaiter(withdraw: boolean) {
  const fixture = await returned()
  const { current } = fixture
  const journal = current.journal()
  const waiting = hostTestOperationId()
  await current.host.serialize(sessionId, async () => {
    await journal.queuedMessages.insert({
      messageId: waiting,
      body: hostTestMessage('waiting'),
      deliveryMode: 'queue',
      unattended: false
    })
    await journal.markQueueReopen(current.store.getConversation(sessionId)!.currentFence, 'close')
    expect(await journal.queuedMessages.pauses()).toContainEqual(
      expect.objectContaining({ reason: 'restarted' })
    )
    if (withdraw) {
      await journal.queuedMessages.withdraw([waiting])
    }
  })
  return { ...fixture, waiting }
}

it('keeps the pause effective until Resume and permits Retry after the waiter ran on the same thread', async () => {
  const { current, id, waiting } = await closeWithWaiter(false)
  const fence = () => current.store.getRecord(sessionId)!.lease.runtimeFence
  const before = fence()
  const blocked = hostTestOperationId()
  expect(await current.sendNow(id, blocked)).toMatchObject({
    ok: false,
    refusal: { message: expect.stringContaining('Resume the queue') }
  })
  expect(await current.submission(blocked)).toBeUndefined()
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: true } })
  await eventually(async () => expect((await current.handoff(waiting))?.handedOverAt).toBeDefined())
  const other = await current.handoffId(waiting)
  await current.settleAccepted(other, 'waiter-turn')
  await eventually(async () =>
    expect((await current.submission(other))?.dispatchState).toBe('accepted')
  )
  expect(fence()).toBeGreaterThan(before)
  expect(await current.queuePause()).toBeNull()
  const fresh = await retryRequest(current, id)
  fresh.envelope.expectedRuntimeFence = fence()
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, fresh)).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await current.submission(fresh.envelope.clientOperationId))?.handedOverAt).toBeDefined()
  )
})

it('allows Retry after close and withdrawal of the only waiting card when Resume cannot lift anything', async () => {
  const { current, id, card } = await closeWithWaiter(true)
  expect(await current.drafts()).toEqual([{ messageId: id, state: 'returned' }])
  expect(await current.queuePause()).toBeNull()
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: false } })
  const op = hostTestOperationId()
  expect(await current.sendNow(id, op)).toMatchObject({ ok: true })
  expect(await card()).toMatchObject({ state: 'dispatched', consumedAs: op })
})
