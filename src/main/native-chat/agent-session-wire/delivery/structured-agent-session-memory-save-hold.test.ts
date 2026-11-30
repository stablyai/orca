import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionMessagePayload } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestMessage,
  hostTestOperationId
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'

/** The turn that ended just before a save: the writer admits a save only while it is the newest. */
async function triggerTurn(current: QueuedMessageTestRig): Promise<void> {
  const journal = (await current.host.conversation(HOST_TEST_SESSION)).journal
  const fence = current.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
  const opener = { provider: 'orca' as const, clientMessageId: 'trigger-opener' }
  await journal.appendItem(opener, hostTestMessage('trigger'), {
    fence,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'trigger' },
    {
      kind: 'turn',
      turnId: 'trigger',
      providerTurnId: 'trigger',
      userItemId: agentJournalItemKey(opener),
      state: 'completed',
      outcome: 'success',
      startedAt: 1,
      completedAt: 2
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

describe('a memory save holds the chat to itself', () => {
  let rig: QueuedMessageTestRig | undefined
  afterEach(async () => {
    await rig?.dispose()
    rig = undefined
  })

  /** Opens a running turn with `origin` (memory-save) or an ordinary message. */
  async function runningTurn(memorySave: boolean): Promise<QueuedMessageTestRig> {
    rig = await createQueuedMessageTestRig()
    const current = rig
    if (memorySave) {
      await triggerTurn(current)
    }
    const body = {
      ...hostTestMessage('opener'),
      ...(memorySave ? { origin: 'memory-save' as const, memorySave: { percent: 76 } } : {})
    }
    const id = hostTestOperationId()
    const fields = { body: agentSessionMessagePayload(body) }
    const sent = current.envelope(fields, 'agentSession.send', id)
    expect(
      await current.host.send(QUEUED_RIG_CALLER, {
        envelope: sent,
        ...fields,
        body,
        ...(memorySave ? { memorySaveAfterTurnId: 'trigger' } : {})
      })
    ).toMatchObject({ ok: true })
    await eventually(async () => {
      expect((await current.submission(id))?.handedOverAt).toBeDefined()
    })
    return current
  }

  /** Sends Orca's memory save the way the bot watch does (no person, queue only if busy). */
  function sendSave(current: QueuedMessageTestRig) {
    const body = {
      ...hostTestMessage('save memory'),
      origin: 'memory-save' as const,
      memorySave: { percent: 76 }
    }
    const id = hostTestOperationId()
    const fields = { body: agentSessionMessagePayload(body), delivery: 'queue-if-active' as const }
    const sent = current.envelope(fields, 'agentSession.send', id)
    return {
      id,
      result: current.host.send(QUEUED_RIG_CALLER, {
        envelope: sent,
        ...fields,
        body,
        memorySaveAfterTurnId: 'trigger'
      })
    }
  }

  async function stateOf(current: QueuedMessageTestRig, messageId: string) {
    const { queuedMessages } = (await current.host.conversation(HOST_TEST_SESSION)).journal
    return (await queuedMessages.get(messageId))?.state
  }

  it('Send now on a card during an ordinary turn hands it over (control)', async () => {
    const current = await runningTurn(false)
    const { queuedMessages } = (await current.host.conversation(HOST_TEST_SESSION)).journal
    await queuedMessages.insert({ messageId: 'owner', body: hostTestMessage('owner card') })
    expect(await current.sendNow('owner')).toMatchObject({ ok: true, value: { submission: {} } })
    expect(await stateOf(current, 'owner')).toBe('dispatched')
  })

  it('Send now on a card during a save waits for it instead of steering in', async () => {
    const current = await runningTurn(true)
    const { queuedMessages } = (await current.host.conversation(HOST_TEST_SESSION)).journal
    await queuedMessages.insert({ messageId: 'owner', body: hostTestMessage('owner card') })
    const sent = await current.sendNow('owner')
    expect(sent).toMatchObject({ ok: true, value: { queued: { messageId: 'owner' } } })
    expect(await stateOf(current, 'owner')).toBe('waiting')
    // Nothing is dropped: it is still the one card, kept to go first once the save ends.
    expect((await current.drafts()).map(({ messageId }) => messageId)).toEqual(['owner'])
  })

  it('Send now waits behind a save the agent has not started yet', async () => {
    rig = await createQueuedMessageTestRig()
    const current = rig
    await triggerTurn(current)
    const release = current.holdNextStart()
    const save = sendSave(current)
    expect(await save.result).toMatchObject({ ok: true })
    const { queuedMessages } = (await current.host.conversation(HOST_TEST_SESSION)).journal
    await queuedMessages.insert({ messageId: 'owner', body: hostTestMessage('owner card') })
    expect(await current.sendNow('owner')).toMatchObject({
      ok: true,
      value: { queued: { messageId: 'owner' } }
    })
    release()
    await eventually(async () =>
      expect((await current.submission(save.id))?.handedOverAt).toBeDefined()
    )
    expect(await stateOf(current, 'owner')).toBe('waiting')
  })

  it('a save that would have to wait is refused, never parked as a card', async () => {
    rig = await createQueuedMessageTestRig()
    const current = rig
    await triggerTurn(current)
    // Someone's message got in between the idle check and the save's admission.
    await current.workingSend()
    expect(await sendSave(current).result).toMatchObject({ ok: false })
    expect(await current.drafts()).toEqual([])
  })

  it('a card parked during a save is kept once through Stop and a restart', async () => {
    const current = await runningTurn(true)
    const { queuedMessages } = (await current.host.conversation(HOST_TEST_SESSION)).journal
    await queuedMessages.insert({ messageId: 'owner', body: hostTestMessage('owner card') })
    await current.sendNow('owner')
    expect(await current.stop()).toMatchObject({ ok: true })
    const once = async () =>
      expect(
        (await current.drafts()).filter(({ messageId }) => messageId === 'owner')
      ).toHaveLength(1)
    await once()
    await current.quitRestartHostProcess()
    await once()
  })
})
