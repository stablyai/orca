import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

vi.mock(
  '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

// A pick passes a failed turn of the agent it leaves; Interrupt & send ends the turn with no Stop.
let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

function journal() {
  return rig!.host.collaboratorsForTests().sessions.get(SESSION)!.journal
}

/** The provider's turn for the send `id`, as its events would journal it. */
async function providerTurn(
  id: string,
  state: 'running' | 'completed' | 'interrupted',
  outcome?: 'failure'
) {
  await journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      ...(outcome ? { outcome } : {}),
      ...(state === 'running' ? { state } : { state, completedAt: HOST_TEST_NOW })
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

/** A running turn that is only retrying a busy server. */
async function retryingTurn(current: QueuedMessageTestRig): Promise<string> {
  const working = await current.workingSend()
  await current.settleAccepted(working, 'working')
  await providerTurn(working, 'running')
  await journal().appendItem(
    { provider: 'orca', clientMessageId: 'retry-3-of-5' },
    {
      kind: 'status',
      ...agentSessionFailureWords(agentSessionFailureFact('providerRetrying'), { surface: 'row' })
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  return working
}

async function queue(
  current: QueuedMessageTestRig,
  text: string,
  agent?: 'codex'
): Promise<string> {
  const result = await current.send(
    text,
    'queue-if-active',
    agent ? { targetSelection: { agent } } : {}
  ).result
  if (!result.ok || !('queued' in result.value)) {
    throw new Error(`expected ${text} to queue, got ${JSON.stringify(result)}`)
  }
  return result.value.queued.messageId
}

async function claudeChat(supportsTurnInterrupt = true): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    supportsTurnInterrupt,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  return rig
}

/** Waits for the queue's next drain step, and any delivery it starts, to finish. */
function drained(current: QueuedMessageTestRig): Promise<void> {
  return current.host.queued.refresh.andDeliver(SESSION)
}

/** The sends handed to the provider that carry `text`. */
function dispatched(current: QueuedMessageTestRig, text: string) {
  return current.dispatch.mock.calls.filter(([call]) => JSON.stringify(call).includes(text))
}

it('hands a pick to its agent once the turn ahead of it fails, with no Resume', async () => {
  const current = await claudeChat()
  const working = await retryingTurn(current)
  const pick = await queue(current, 'continue on Codex', 'codex')

  await providerTurn(working, 'completed', 'failure')
  await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
  await eventually(() => expect(dispatched(current, 'continue on Codex')).toHaveLength(1))
  // The old agent is closed before the picked agent takes the card.
  const handover = dispatched(current, 'continue on Codex')[0]!
  const handedAt =
    current.dispatch.mock.invocationCallOrder[current.dispatch.mock.calls.indexOf(handover)]!
  expect(current.closeSession.mock.invocationCallOrder[0]).toBeLessThan(handedAt)
  expect((await current.handoff(pick))?.clientMessageId).toBeDefined()
})

it.each(['interrupted', 'failed'] as const)(
  'Interrupt & send on a pick ends a retrying turn with no Stop or pause, and the turn ending %s hands it over once',
  async (ending) => {
    const current = await claudeChat()
    const working = await retryingTurn(current)
    const pick = await queue(current, 'continue on Codex', 'codex')

    const press = hostTestOperationId()
    const pressed = await current.sendNow(pick, press)
    expect(pressed).toMatchObject({ ok: true, value: { queued: { messageId: pick } } })
    // The same press again, as a lost reply's retry sends it, interrupts nothing more.
    expect(await current.sendNow(pick, press)).toMatchObject({ ok: true })
    await eventually(() => expect(current.interruptTurn).toHaveBeenCalledTimes(1))
    expect(current.interruptTurn.mock.calls[0]![0]).toMatchObject({ turnId: `turn-of-${working}` })
    expect(current.cancelTurn).not.toHaveBeenCalled()
    expect(await journal().queuedMessages.userStopInForce()).toBeNull()

    // The provider answers the interrupt by ending the turn.
    await providerTurn(
      working,
      ending === 'failed' ? 'completed' : 'interrupted',
      ending === 'failed' ? 'failure' : undefined
    )
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
    await eventually(() => expect(dispatched(current, 'continue on Codex')).toHaveLength(1))
    expect(await journal().queuedMessages.userStopInForce()).toBeNull()
    expect(await current.queuePause()).toBeNull()
    await drained(current)
    expect(dispatched(current, 'continue on Codex')).toHaveLength(1)
  }
)

// A rewind drops the failed turn and its pause, so a card only that pause holds would send itself.
it('says a rewind keeps only the cards a restart holds, and then sends none of them', async () => {
  const current = await createQueuedMessageTestRig({
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    rewind: async () => ({ ok: true })
  })
  rig = current
  const working = await retryingTurn(current)
  const older = await queue(current, 'before the restart')
  await providerTurn(working, 'completed', 'failure')
  await drained(current)
  await current.crashRestartHostFromDisk()
  await current.host.reconcileRestartLeases()
  await current.host.conversation(SESSION)
  const fence = () => current.store.getRecord(SESSION)!.lease.runtimeFence
  const newer = current.send('behind the failure', 'queue-if-active', {
    writtenBehindTurn: true,
    fence: fence()
  })
  expect(await newer.result).toMatchObject({ ok: true, value: { queued: { messageId: newer.id } } })

  const cards = async () => {
    const read = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    return read.ok
      ? read.page.queuedMessages?.map((card) => [
          card.messageId,
          card.queuePaused,
          card.heldThroughRewind
        ])
      : undefined
  }
  expect(await cards()).toEqual([
    [older, true, true],
    [newer.id, true, undefined]
  ])

  expect(await current.deleteQueued(newer.id)).toMatchObject({ ok: true })
  const fields = {
    itemId: agentJournalSubmissionKey(working),
    expectedEpoch: journal().cursor().epoch
  }
  const envelope = {
    ...current.envelope(fields, 'agentSession.rewind', hostTestOperationId()),
    expectedRuntimeFence: fence()
  }
  expect(
    await current.host.mutations.rewind(QUEUED_RIG_CALLER, { envelope, ...fields })
  ).toMatchObject({ ok: true })
  await drained(current)
  expect(await cards()).toEqual([[older, true, true]])
  expect(current.dispatch).toHaveBeenCalledTimes(1)
})
