import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { heldChatSentNext } from '../../../../bots/bot-held-chat-request'
import {
  chatMailHold,
  describeMailboxDeliveryHold
} from '../../../../runtime/orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import { readStructuredMailAdmitFacts } from '../../../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

// Another agent's mail behind a transient failed turn runs as the next turn, while permanent
// failures and usage limits hold it; the person's own queued follow-ups stay held until the chat
// continues.
let rig: QueuedMessageTestRig

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
})

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

function journal() {
  return rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
}

/** The provider's turn for the person's send `id`. */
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

/** A finished root turn ended by a typed failure status row. */
async function appendFailedTurnWithKind(kind: AgentSessionFailureKind, name = `failed-${kind}`) {
  const turn = { provider: 'orca' as const, clientMessageId: name }
  await journal().appendItem(
    turn,
    {
      kind: 'turn',
      turnId: name,
      providerTurnId: name,
      state: 'completed',
      outcome: 'failure',
      startedAt: HOST_TEST_NOW,
      completedAt: HOST_TEST_NOW
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal().appendItem(
    { provider: 'orca', clientMessageId: `${name}-status` },
    {
      kind: 'status',
      ...agentSessionFailureWords(agentSessionFailureFact(kind), { surface: 'row' })
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
  )
}

/** A running turn with the person's follow-up queued behind it; resolves to both ids. */
async function personQueued(): Promise<{ working: string; followUp: string }> {
  const working = await rig.workingSend()
  await rig.settleAccepted(working, 'working')
  await providerTurn(working, 'running')
  const result = await rig.send('then fix the tests', 'queue-if-active').result
  if (!result.ok || !('queued' in result.value)) {
    throw new Error(`expected a queued follow-up, got ${JSON.stringify(result)}`)
  }
  return { working, followUp: result.value.queued.messageId }
}

/** Another agent's mail; the card id when it queued, or the send id when it ran at once. */
async function mail(): Promise<{ queued?: string; sent?: string }> {
  const send = rig.send('update the install docs', 'queue-if-active', {
    internal: true,
    from: MAIL
  })
  const result = await send.result
  if (!result.ok) {
    throw new Error(`mail refused: ${JSON.stringify(result)}`)
  }
  return 'queued' in result.value ? { queued: result.value.queued.messageId } : { sent: send.id }
}

describe("another agent's mail after a failed turn", () => {
  it('runs as the next turn while the person’s follow-up stays held', async () => {
    rig = await createQueuedMessageTestRig()
    const { working, followUp } = await personQueued()
    await providerTurn(working, 'completed', 'failure')
    expect(await rig.queuePause()).toEqual({ reason: 'failed' })
    const sent = await mail()
    expect(sent.queued).toBeUndefined()
    await eventually(async () =>
      expect((await rig.submission(sent.sent!))?.handedOverAt).toBeDefined()
    )
    expect(await rig.handoff(followUp)).toBeUndefined()
  })

  it('already queued behind a send the agent refused, runs after it', async () => {
    rig = await createQueuedMessageTestRig()
    const { working, followUp } = await personQueued()
    await providerTurn(working, 'completed', 'failure')
    const retry = rig.send('try again')
    expect(await retry.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await rig.submission(retry.id))?.handedOverAt).toBeDefined()
    )
    const sent = await mail()
    expect(sent.queued).toBeDefined()
    await rig.settleRejected(retry.id, 'overloaded')
    await eventually(async () =>
      expect((await rig.handoff(sent.queued!))?.handedOverAt).toBeDefined()
    )
    expect(await rig.handoff(followUp)).toBeUndefined()
  })

  it('waits behind a usage limit', async () => {
    rig = await createQueuedMessageTestRig()
    await appendUsageLimitedTurn(journal(), { fence: 1, resetsAt: HOST_TEST_NOW + 60_000 })
    const sent = await mail()
    expect(sent.queued).toBeDefined()
    expect(await journal().queuedMessages.failureHolds()).toBe(true)
    expect(await rig.handoff(sent.queued!)).toBeUndefined()
  })

  it('waits behind a usage limit while another send is still pending', async () => {
    rig = await createQueuedMessageTestRig()
    await appendUsageLimitedTurn(journal(), { fence: 1, resetsAt: HOST_TEST_NOW + 60_000 })
    const pending = rig.send('are you there?')
    expect(await pending.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await rig.submission(pending.id))?.dispatchState).toBe('pending')
    )
    expect(await journal().queuedMessages.failureHolds()).toBe(true)
  })

  it.each([
    'providerRejected',
    'notSignedIn',
    'modelUnavailable',
    'modelNotSelected',
    'contextFull'
  ] as const)('waits behind a permanent %s failure', async (kind) => {
    rig = await createQueuedMessageTestRig()
    await appendFailedTurnWithKind(kind)
    const sent = await mail()
    expect(sent.queued).toBeDefined()
    expect(await journal().queuedMessages.failureHolds()).toBe(true)
    expect(await rig.queuePause()).toEqual({ reason: 'failed' })
    expect(await rig.handoff(sent.queued!)).toBeUndefined()
  })

  it('runs after a transient providerUnavailable failure while the person’s follow-up stays held', async () => {
    rig = await createQueuedMessageTestRig()
    const { working, followUp } = await personQueued()
    await providerTurn(working, 'completed', 'failure')
    await journal().appendItem(
      { provider: 'orca', clientMessageId: `${working}-unavailable` },
      {
        kind: 'status',
        ...agentSessionFailureWords(agentSessionFailureFact('providerUnavailable'), {
          surface: 'row'
        })
      },
      {
        fence: 1,
        turnScope: {
          kind: 'turn',
          turnItemId: agentJournalItemKey({
            provider: 'codex',
            threadId: THREAD,
            turnId: `turn-of-${working}`,
            ordinal: 0
          })
        }
      }
    )
    expect(await journal().queuedMessages.failureHolds()).toBe(false)
    const sent = await mail()
    expect(sent.queued).toBeUndefined()
    await eventually(async () =>
      expect((await rig.submission(sent.sent!))?.handedOverAt).toBeDefined()
    )
    expect(await rig.handoff(followUp)).toBeUndefined()
  })

  it('resumes held mail after a permanent failure when the person clicks Resume', async () => {
    rig = await createQueuedMessageTestRig()
    await appendFailedTurnWithKind('providerRejected')
    const sent = await mail()
    expect(sent.queued).toBeDefined()
    expect(await rig.handoff(sent.queued!)).toBeUndefined()

    expect(await rig.resume()).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await rig.handoff(sent.queued!))?.handedOverAt).toBeDefined()
    )
    expect(await journal().queuedMessages.failureHolds()).toBe(false)
  })

  it('resumes held mail after a permanent failure once a later turn succeeds', async () => {
    rig = await createQueuedMessageTestRig()
    await appendFailedTurnWithKind('providerRejected')
    const sent = await mail()
    expect(sent.queued).toBeDefined()

    const manual = rig.send('continue from here')
    expect(await manual.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await rig.submission(manual.id))?.handedOverAt).toBeDefined()
    )
    await rig.settleAccepted(manual.id, 'working')
    await providerTurn(manual.id, 'running')
    await providerTurn(manual.id, 'completed')

    await eventually(async () =>
      expect((await rig.handoff(sent.queued!))?.handedOverAt).toBeDefined()
    )
    expect(await journal().queuedMessages.failureHolds()).toBe(false)
  })

  it('reports a generic failed-turn receipt and held-chat copy for a non-usage failure', async () => {
    rig = await createQueuedMessageTestRig()
    setStructuredAgentSessionHost(rig.host)
    await appendFailedTurnWithKind('providerRejected')
    const usageLimitCutSpy = vi.spyOn(journal().reads, 'usageLimitCut')

    const facts = await readStructuredMailAdmitFacts(SESSION)
    expect(facts).not.toBeNull()
    const hold = chatMailHold(facts!)
    expect(hold).toEqual({ kind: 'failed-turn' })
    expect(usageLimitCutSpy).not.toHaveBeenCalled()
    const receipt = describeMailboxDeliveryHold('worker', hold!)
    expect(receipt).toBe(
      "Queued. worker's last turn failed; delivery waits until a person continues the chat."
    )
    expect(receipt.toLowerCase()).not.toContain('usage limit')

    const baseRecord = {
      fromBotId: null,
      fromBotName: null,
      toBotId: 'bot-1',
      toBotName: 'Helper',
      depth: 0,
      askers: [],
      request: null,
      conversation: null
    }
    const botNext = heldChatSentNext(
      { ...baseRecord, purpose: 'question' },
      { chat: SESSION, home: true }
    )
    expect(botNext).toContain('the last turn failed')
    expect(botNext.toLowerCase()).not.toContain('usage limit')

    const statusNext = heldChatSentNext(
      { ...baseRecord, purpose: 'status' },
      { chat: SESSION, home: false }
    )
    expect(statusNext).toContain('the last turn failed')
    expect(statusNext).toContain('Nothing comes back.')
    expect(statusNext.toLowerCase()).not.toContain('usage limit')
  })

  it('keeps the usage-limit receipt unchanged for a usageLimitReached failure', async () => {
    rig = await createQueuedMessageTestRig()
    setStructuredAgentSessionHost(rig.host)
    await appendUsageLimitedTurn(journal(), { fence: 1, resetsAt: HOST_TEST_NOW + 60_000 })
    const usageLimitCutSpy = vi.spyOn(journal().reads, 'usageLimitCut')

    const facts = await readStructuredMailAdmitFacts(SESSION)
    expect(facts).not.toBeNull()
    const hold = chatMailHold(facts!)
    expect(hold).toMatchObject({
      kind: 'failed-turn',
      usageLimit: { state: 'off', off: 'setting' }
    })
    expect(usageLimitCutSpy).toHaveBeenCalledTimes(1)
    const receipt = describeMailboxDeliveryHold('worker', hold!)
    expect(receipt).toContain('stopped at its usage limit')
  })

  it('a Stop still holds the person’s follow-up', async () => {
    rig = await createQueuedMessageTestRig()
    const { working, followUp } = await personQueued()
    expect(await rig.stop()).toMatchObject({ ok: true })
    await providerTurn(working, 'interrupted')
    await eventually(async () => expect(await rig.queuePause()).toEqual({ reason: 'stopped' }))
    expect(await rig.handoff(followUp)).toBeUndefined()
  })
})
