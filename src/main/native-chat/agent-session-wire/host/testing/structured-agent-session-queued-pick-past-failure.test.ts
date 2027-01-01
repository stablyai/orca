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

it.each(['taken', 'refused'] as const)(
  'a forced message goes next, once, ahead of waiting messages that keep their order; interrupt %s',
  async (interrupt) => {
    const current = await claudeChat()
    const working = await current.workingSend()
    await current.settleAccepted(working, 'working')
    await providerTurn(working, 'running')
    await queue(current, 'first waiting')
    await queue(current, 'second waiting')
    const forced = await queue(current, 'forced through')
    if (interrupt === 'refused') {
      current.interruptTurn.mockResolvedValueOnce({ cancelled: false, refusal: {} })
    }

    const turnId = `turn-of-${working}`
    const fields = { messageId: forced, interruptTurnId: turnId }
    const press = hostTestOperationId()
    const send = () =>
      current.host.queued.queuedMessageSend(QUEUED_RIG_CALLER, {
        envelope: current.envelope(fields, 'agentSession.queuedMessageSend', press),
        ...fields
      })
    expect(await send()).toMatchObject({ ok: interrupt === 'taken' })
    // A lost reply's retry interrupts nothing more.
    await send()
    expect(current.interruptTurn).toHaveBeenCalledTimes(1)
    expect(current.interruptTurn.mock.calls[0]![0]).toMatchObject({
      turnId,
      endsCommand: true
    })
    // It waits for the turn to end rather than joining the one being interrupted.
    await drained(current)
    expect(dispatched(current, 'forced through')).toHaveLength(0)

    await providerTurn(working, 'interrupted')
    await eventually(() => expect(dispatched(current, 'forced through')).toHaveLength(1))
    expect(dispatched(current, 'first waiting')).toHaveLength(0)
    expect(await current.queuePause()).toBeNull()
    const left = await journal().queuedMessages.nextInputCard()
    expect(JSON.stringify(left?.body)).toContain('first waiting')
  }
)

it('a forced message never ends a later turn than the one the person saw', async () => {
  const current = await claudeChat()
  const working = await current.workingSend()
  await current.settleAccepted(working, 'working')
  await providerTurn(working, 'running')
  const forced = await queue(current, 'forced through')
  const fields = { messageId: forced, interruptTurnId: 'turn-that-ended' }
  const press = hostTestOperationId()
  const sent = await current.host.queued.queuedMessageSend(QUEUED_RIG_CALLER, {
    envelope: current.envelope(fields, 'agentSession.queuedMessageSend', press),
    ...fields
  })
  expect(sent).toMatchObject({ ok: true })
  expect(current.interruptTurn).not.toHaveBeenCalled()
})

it('a forced message passes an earlier one that someone is editing', async () => {
  const current = await claudeChat()
  const working = await current.workingSend()
  await current.settleAccepted(working, 'working')
  await providerTurn(working, 'running')
  const edited = await queue(current, 'being edited')
  const forced = await queue(current, 'forced through')
  const row = await journal().queuedMessages.get(edited)
  await current.host.queued.queuedMessageEditHold(
    { callerKey: 'window-2' },
    {
      sessionId: SESSION,
      messageId: edited,
      editId: hostTestOperationId(),
      action: 'acquire',
      expectedBodyFingerprint: row!.fingerprint
    }
  )
  const fields = { messageId: forced, interruptTurnId: `turn-of-${working}` }
  await current.host.queued.queuedMessageSend(QUEUED_RIG_CALLER, {
    envelope: current.envelope(fields, 'agentSession.queuedMessageSend', hostTestOperationId()),
    ...fields
  })
  await providerTurn(working, 'interrupted')
  await eventually(() => expect(dispatched(current, 'forced through')).toHaveLength(1))
  expect(dispatched(current, 'being edited')).toHaveLength(0)
})
