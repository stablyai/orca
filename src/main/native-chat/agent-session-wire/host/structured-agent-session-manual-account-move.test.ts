import {
  ask,
  busy,
  setup,
  rig,
  enqueue,
  storedTurnEnd
} from './structured-agent-session-manual-account-move.test-fixture'
import { AgentSessionAcquisitionRootExitObservedError } from '../acquisition/structured-agent-session-acquisition-errors'
import { moving } from './structured-agent-session-account-move-transition'
import { expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { QUEUED_RIG_CALLER } from './testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as id,
  HOST_TEST_THREAD as threadId,
  hostTestOperationId
} from './testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from './testing/structured-agent-session-queued-message-rig-provider.test-fixture'
it('saves a sleeping destination without another start and rejects the old revision', async () => {
  const snapshot = await setup()
  expect(await rig.host.moveAccount(await snapshot())).toEqual({ outcome: 'assigned' })
  const cold = await snapshot()
  expect(cold.record.pendingAccountMove).toEqual({ accountId: 'b', launchFence: 1 })
  expect(
    await rig.host.moveAccount({
      ...cold,
      accountId: null,
      facts: { ...cold.facts, availability: new Map([[null, 'available']]) }
    })
  ).toEqual({ outcome: 'assigned' })
  expect((await rig.host.moveAccount(cold)).outcome).toBe('superseded')
  await rig.host.serialize(id, async () => {})
  expect(rig.starts).toHaveBeenCalledTimes(1)
})
it.each(['approval', 'question'] as const)(
  'interrupts an open %s and continues before queued mail and typed input',
  async (kind) => {
    const snapshot = await busy()
    const cards = await rig.drafts()
    const before = await snapshot()
    await ask(kind, before.turn!.itemId)
    expect((await rig.host.moveAccount(before)).outcome).toBe('refused')
    const input = await snapshot()
    expect(input.turn?.promptIds).toHaveLength(1)
    await rig.store.renewLeases([
      {
        sessionId: id,
        fence: 1,
        now: HOST_TEST_NOW + 10000,
        childProbe: { outcome: 'identity-matched', matchedOn: ['held-child'] }
      }
    ])
    await rig
      .journal()
      .appendItem(
        { provider: 'codex', threadId, turnId: 'work', ordinal: 1 },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'more' }] },
        { fence: 1, turnScope: { kind: 'turn', turnItemId: input.turn!.itemId } }
      )
    const release = rig.holdNextStart()
    const pending = rig.host.moveAccount(input)
    await eventually(() => expect(rig.starts).toHaveBeenCalledTimes(2))
    const ids = cards.map((c) => c.messageId)
    ids.push(await enqueue('mail'))
    release()
    const outcome = await Promise.race([
      pending,
      eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2)).then(() => null)
    ])
    expect(outcome).toBeNull()
    const sent = rig.dispatch.mock.calls[1][0]
    expect(sent.clientMessageId).toBe(input.operationId)
    expect(sent.body.blocks[0]).toMatchObject({
      text: expect.stringMatching(/question or approval.*declined.*move did that, not the user/i)
    })
    expect((await rig.journal().reads.item(input.turn!.promptIds[0]))?.body).toMatchObject({
      kind,
      resolution: { state: 'cancelled', selectedOptionId: null }
    })
    const answer = { itemId: input.turn!.promptIds[0], expectedRevision: 1, optionId: 'yes' }
    const envelope = rig.envelope(answer, `agentSession.respondTo:${kind}`, hostTestOperationId())
    const late = await rig.host.mutations.respondToPrompt(QUEUED_RIG_CALLER, {
      ...answer,
      kind,
      envelope: {
        ...envelope,
        expectedRuntimeFence: rig.store.requireWritableRecord(id).lease.runtimeFence
      }
    })
    expect(late.ok).toBe(false)
    ids.push(await enqueue('typed'))
    expect((await rig.drafts()).map((c) => c.messageId)).toEqual(ids)
    await rig.settleAccepted(input.operationId, 'continued')
    expect(await pending).toEqual({ outcome: 'continued' })
    expect(rig.store.getRecord(id)?.launchedAccount?.accountId).toBe('b')
    expect((await rig.journal().stopMarks.latest())?.event.reason).toBe('host-stop')
    expect(await storedTurnEnd(input.turn!.itemId)).toBe('cancellation')
    for (const messageId of ids) {
      await eventually(async () =>
        expect((await rig.handoff(messageId))?.handedOverAt).toBeDefined()
      )
      await rig.settleAccepted(await rig.handoffId(messageId), messageId)
    }
    expect(rig.dispatch.mock.calls.slice(2).map(([call]) => call.clientMessageId)).toEqual(
      await Promise.all(ids.map((messageId) => rig.handoffId(messageId)))
    )
  },
  20000
)

it('continues when the closing agent writes the end of its cut turn itself, as Claude does', async () => {
  const input = await (await busy(false))()
  const { itemId, turnId, userItemId } = input.turn!
  rig.closeSession.mockImplementationOnce(async () => {
    await rig
      .journal()
      .appendItem(
        { provider: 'codex', threadId, turnId, ordinal: 0 },
        { kind: 'turn', turnId, userItemId, state: 'interrupted', completedAt: HOST_TEST_NOW },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    return true
  })
  const move = rig.host.moveAccount(input)
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  await rig.settleAccepted(input.operationId, 'continued')
  expect(await move).toEqual({ outcome: 'continued' })
  expect(await storedTurnEnd(itemId)).toBe('cancellation')
})
it.each(['bot', 'later'] as const)(
  'lets %s work finish and saves the move for the next turn',
  async (kind) => {
    const input = await (await busy(false))()
    if (kind === 'bot') {
      rig.host.deps.isBotHome = (workspaceId) => workspaceId === input.record.location.workspaceId
    }
    const turn = input.turn!
    const asked = kind === 'bot' ? turn : { ...turn, itemId: 'the turn that ran when asked' }
    expect(await rig.host.moveAccount({ ...input, turn: asked })).toEqual({ outcome: 'assigned' })
    expect(rig.host.reads.agentRunning(id)).toBe(true)
    expect(await storedTurnEnd(turn.itemId)).toBe('running')
    expect(await rig.journal().stopMarks.latest()).toBeNull()
    expect(rig.store.getRecord(id)?.pendingAccountMove).toEqual({ accountId: 'b', launchFence: 1 })
  }
)
it('saves the move of a stopped chat whose failed start hid how its last run ended', async () => {
  const snapshot = await setup()
  const h = rig.host.collaboratorsForTests()
  await h.serialize(id, () => h.lifetime.stopAgent(id, { cause: 'host-stop' }))
  const input = await snapshot()
  input.record.lease.deathEvidence!.ownerFence! += 5
  expect(await rig.host.moveAccount(input)).toEqual({ outcome: 'assigned' })
  expect(rig.store.getRecord(id)?.pendingAccountMove).toEqual({ accountId: 'b', launchFence: 1 })
  expect(rig.starts).toHaveBeenCalledTimes(1)
})
it('refuses an unidentified worker before stopping its writer', async () => {
  const snapshot = await busy()
  const input = await snapshot()
  expect(await rig.host.moveAccount({ ...input, hasActiveWorkerDispatch: () => true })).toEqual({
    outcome: 'refused',
    reason: 'worker-changed'
  })
  expect(rig.host.reads.agentRunning(id)).toBe(true)
  expect(await rig.journal().stopMarks.latest()).toBeNull()
})
it('leaves a prior restart pause alone and refuses a stale input watermark', async () => {
  const snapshot = await busy()
  const old = await snapshot()
  await rig.journal().markQueueReopen(1, 'restart')
  const pauses = await rig.journal().queuedMessages.pauses()
  expect(await rig.host.moveAccount(old)).toEqual({ outcome: 'superseded' })
  const res = await rig.host.moveAccount(await snapshot())
  expect(res).toEqual({ outcome: 'refused', reason: 'queue-paused' })
  expect(await rig.journal().queuedMessages.pauses()).toEqual(pauses)
  expect(rig.host.reads.agentRunning(id)).toBe(true)
})
it.each(['kill', 'lost', 'late', 'read'])(
  'leaves cards held without a successor on %s evidence',
  async (kind) => {
    const input = await (await busy())()
    if (kind === 'kill') {
      rig.closeSession.mockRejectedValueOnce(
        new AgentSessionAcquisitionRootExitObservedError('sent', 'kill-delivered')
      )
    } else if (kind === 'read') {
      const reads = rig.journal().reads
      const generation = reads.generation.bind(reads)
      vi.spyOn(reads, 'generation').mockImplementation(async (request) => {
        if (!rig.host.reads.agentRunning(id) && request?.itemIds?.includes(input.turn!.itemId)) {
          throw new Error('failed read')
        }
        return generation(request)
      })
    } else if (kind === 'late') {
      rig.closeSession.mockRejectedValueOnce(new Error('timeout'))
    } else {
      rig.closeSession.mockImplementationOnce(async (_, observe) => {
        observe?.({ outcomeLost: true })
        return true
      })
    }
    expect(await rig.host.moveAccount(input)).toMatchObject({
      outcome: 'interrupted-without-resume',
      exitProven: kind === 'read'
    })
    if (kind === 'late') {
      const h = rig.host.collaboratorsForTests()
      await h.serialize(id, () => h.lifetime.stopAgent(id, { cause: 'host-stop' }))
    }
    await rig.host.queued.refresh.andDeliver(id)
    expect(rig.starts).toHaveBeenCalledTimes(1)
    expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
  }
)
it('keeps only the saved pause after a crash between stopping and admission', async () => {
  const input = await (await busy())()
  const old = rig.host
  const cards = await rig.drafts()
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const original = old.send
  vi.spyOn(old, 'send').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await gate.promise
    return original(...args)
  })
  const cancel = new AbortController()
  const session = old.collaboratorsForTests().sessions.get(id)!
  const pending = old.moveAccount({ ...input, signal: cancel.signal })
  await entered.promise
  expect(moving.has(session.journal)).toBe(true)
  old.stopDelivery()
  await rig.crashRestartHostFromDisk()
  cancel.abort()
  gate.resolve()
  await pending
  expect(moving.has(session.journal)).toBe(false)
  // A worker's coordinator still hears of the work a crash left stopped.
  await rig.host.conversation(id)
  expect(await rig.host.restartResume.stoppedTurn!(id)).toBe('work')
  expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
  expect((await rig.drafts()).map((c) => c.messageId)).toEqual(cards.map((c) => c.messageId))
  expect(rig.starts).toHaveBeenCalledTimes(1)
})
it('rejects a late start after revocation without releasing waiting input', async () => {
  const input = await (await busy())()
  const release = rig.holdNextStart()
  const cancel = new AbortController()
  const pending = rig.host.moveAccount({ ...input, signal: cancel.signal })
  await eventually(() => expect(rig.starts).toHaveBeenCalledTimes(2))
  await enqueue('mail')
  cancel.abort()
  release()
  expect(await pending).toMatchObject({ outcome: 'interrupted-without-resume', exitProven: true })
  await rig.host.queued.refresh.andDeliver(id)
  expect(await rig.drafts()).toHaveLength(4)
  await eventually(() => expect(rig.host.startingSessionIds()).not.toContain(id))
  expect(rig.dispatch).toHaveBeenCalledTimes(1)
  expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
})
it('lets Resume win before admission and never queues a synthetic card', async () => {
  const input = await (await busy())()
  const original = rig.host.send
  let resumed = false
  vi.spyOn(rig.host, 'send').mockImplementationOnce(async (...args) => {
    resumed = (
      await rig.host.queued.queuedMessagesResume(QUEUED_RIG_CALLER, {
        envelope: {
          ...rig.envelope({}, 'agentSession.queuedMessagesResume', hostTestOperationId()),
          expectedRuntimeFence: rig.store.requireWritableRecord(id).lease.runtimeFence
        }
      })
    ).ok
    return original(...args)
  })
  expect((await rig.host.moveAccount(input)).outcome).not.toBe('continued')
  expect(resumed).toBe(true)
  expect(await rig.journal().queuedMessages.get(input.operationId)).toBeNull()
  expect(await rig.journal().reads.submission(input.operationId)).toBeUndefined()
  expect(moving.has(rig.host.collaboratorsForTests().sessions.get(id)!.journal)).toBe(false)
})
it.each(['reply', 'read'])('undoes its pause before Stop on a lost %s', async (fault) => {
  const snapshot = await busy()
  const journal = rig.journal()
  const mark = journal.markQueueReopen.bind(journal)
  vi.spyOn(journal, 'markQueueReopen').mockImplementationOnce(async (...args) => {
    await mark(...args)
    if (fault === 'reply') {
      throw new Error('reply lost')
    }
    vi.spyOn(journal.queuedMessages, 'pauses').mockRejectedValueOnce(new Error('read'))
  })
  expect(await rig.host.moveAccount(await snapshot())).toEqual({ outcome: 'failed' })
  expect(moving.has(rig.host.collaboratorsForTests().sessions.get(id)!.journal)).toBe(false)
  expect(await rig.queuePause()).toBeNull()
  expect(rig.host.reads.agentRunning(id)).toBe(true)
  expect(await rig.drafts()).toHaveLength(3)
  expect(rig.starts).toHaveBeenCalledTimes(1)
})
function completeTurn(userItemId: string) {
  return rig.journal().appendItem(
    { provider: 'codex', threadId, turnId: 'work', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'work',
      userItemId,
      state: 'completed',
      outcome: 'success',
      completedAt: HOST_TEST_NOW + 1
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}
it('stores a destination without continuing a turn completed during close', async () => {
  const input = await (await busy(false))()
  rig.closeSession.mockImplementationOnce(async () => {
    await completeTurn(input.turn!.userItemId)
    return true
  })
  expect(await rig.host.moveAccount(input)).toEqual({ outcome: 'assigned' })
  expect(rig.dispatch).toHaveBeenCalledTimes(1)
})
it('wakes a sleeping queue after a cancelled move without starting when paused', async () => {
  const snapshot = await busy(false)
  const card = await enqueue('first')
  await rig.journal().markQueueReopen(1, 'restart')
  await completeTurn((await snapshot()).turn!.userItemId)
  const h = rig.host.collaboratorsForTests()
  await h.serialize(id, () => h.lifetime.stopAgent(id, { cause: 'host-stop' }))
  const cold = await snapshot()
  expect(cold.child).toBeUndefined()
  expect(await rig.host.moveAccount(cold)).toEqual({ outcome: 'refused', reason: 'queue-paused' })
  await h.serialize(id, async () => {})
  expect(rig.starts).toHaveBeenCalledTimes(1)
  let move!: ReturnType<typeof rig.host.moveAccount>
  await h.serialize(id, async () => {
    await rig.journal().appendQueueResume(1)
    move = rig.host.moveAccount({ ...cold, signal: AbortSignal.abort() })
  })
  expect(await move).toEqual({ outcome: 'superseded' })
  await eventually(async () => expect((await rig.handoff(card))?.handedOverAt).toBeDefined())
  expect(rig.starts).toHaveBeenCalledTimes(2)
})
it('does not assume a skipped close ended a writer', async () => {
  const input = await (await busy())()
  vi.spyOn(rig.host.collaboratorsForTests().lifetime, 'stopAgent').mockResolvedValueOnce(undefined)
  const res = await rig.host.moveAccount(input)
  expect(res).toEqual({ outcome: 'refused', reason: 'exit-not-proven' })
  expect(rig.host.reads.agentRunning(id)).toBe(true)
  expect(rig.starts).toHaveBeenCalledTimes(1)
})
