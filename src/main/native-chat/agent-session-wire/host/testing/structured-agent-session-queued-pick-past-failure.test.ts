import { beginBotSwitch, openBotSwitchJournal } from '../../../../bots/bot-switch-journal'
import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { stageTarget } from './structured-agent-session-staged-target.test-fixture'

vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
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
  return current.host.wakeQueuedMessages.andDeliver(SESSION)
}

/** The sends handed to the provider that carry `text`. */
function dispatched(current: QueuedMessageTestRig, text: string) {
  return current.dispatch.mock.calls.filter(([call]) => JSON.stringify(call).includes(text))
}

it('lets a switch use the lane but waits for the deferred card to be claimed', async () => {
  const current = await claudeChat()
  const working = await retryingTurn(current)
  const pick = await queue(current, 'queued during switch', 'codex')
  await openBotSwitchJournal(current.store, current.root)
  await current.host.serialize(SESSION, async () => {})
  const batch = await beginBotSwitch(current.store, 'bot', [
    { session: SESSION, provider: 'claude', before: null, planned: null }
  ])
  expect(batch).toBeTruthy()
  await providerTurn(working, 'completed', 'failure')
  const observed = drained(current).then(() => current.handoff(pick))
  await current.host.serialize(SESSION, async () => {})
  await batch!.finish(true)
  expect((await observed)?.clientMessageId).toBeDefined()
})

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

it("keeps a pick behind the failed agent's own card, in queue order", async () => {
  const current = await claudeChat()
  const working = await retryingTurn(current)
  const own = await queue(current, 'then fix the tests')
  const pick = await queue(current, 'continue on Codex', 'codex')
  const before = current.dispatch.mock.calls.length

  await providerTurn(working, 'completed', 'failure')
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  await drained(current)
  expect(current.dispatch.mock.calls).toHaveLength(before)
  expect(await current.handoff(own)).toBeUndefined()
  expect(await current.handoff(pick)).toBeUndefined()
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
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

it('does not interrupt for a pick that waits behind another card', async () => {
  const current = await claudeChat()
  await retryingTurn(current)
  await queue(current, 'then fix the tests')
  const pick = await queue(current, 'continue on Codex', 'codex')

  // The interrupt, when there is one, is asked for before the reply.
  expect(await current.sendNow(pick)).toMatchObject({ ok: true, value: { queued: {} } })
  expect(current.interruptTurn).not.toHaveBeenCalled()
})

it('keeps a held card on its own agent when Codex is staged, never interrupting the turn', async () => {
  const current = await claudeChat()
  await retryingTurn(current)
  const held = await queue(current, 'held behind Claude')
  await journal().queuedMessages.hold({ messageIds: [held], reason: 'send_failed' })
  // The card list never shows a staged switch on a held card, so its Send must not act on one.
  const staged = await stageTarget(current, { agent: 'codex', options: { model: 'gpt-6.2-sol' } })
  expect(staged).toMatchObject({ ok: true })

  expect(await current.sendNow(held)).toMatchObject({ ok: true })
  expect(current.interruptTurn).not.toHaveBeenCalled()
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
})

it('hands a pick over at failure on an agent that cannot end just its turn, never interrupting', async () => {
  const current = await claudeChat(false)
  const working = await retryingTurn(current)
  const pick = await queue(current, 'continue on Codex', 'codex')

  expect(await current.sendNow(pick)).toMatchObject({ ok: true, value: { queued: {} } })
  await providerTurn(working, 'completed', 'failure')
  await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
  await eventually(() => expect(dispatched(current, 'continue on Codex')).toHaveLength(1))
  expect(current.interruptTurn).not.toHaveBeenCalled()
  expect(current.cancelTurn).not.toHaveBeenCalled()
})
