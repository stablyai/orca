import { afterEach, describe, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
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

// A card the person queued before a restart waits for them; the chat must say so instead of
// showing a queue that silently never sends while other agents' mail runs past it.
let rig: QueuedMessageTestRig

afterEach(() => rig.dispose())

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

function journal() {
  return rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
}

async function runningTurn(id: string) {
  await journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      state: 'running'
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

/** Queues `text` behind a running turn and returns the card id. */
async function queuedBehindRunningTurn(text: string, from?: AgentMessageSource): Promise<string> {
  const working = await rig.workingSend()
  await rig.settleAccepted(working, 'working')
  await runningTurn(working)
  const result = await rig.send(text, 'queue-if-active', from ? { internal: true, from } : {})
    .result
  if (!result.ok || !('queued' in result.value)) {
    throw new Error(`expected a queued card, got ${JSON.stringify(result)}`)
  }
  return result.value.queued.messageId
}

/** The restarted host starts a fresh agent process for the send. */
async function dispatched(id: string) {
  await eventually(async () => {
    if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      rig.proveOpen()
    }
    expect(rig.dispatch.mock.calls.some(([call]) => call.clientMessageId === id)).toBe(true)
  })
}

describe('a queue held across a restart', () => {
  it('shows the pause for the person’s card, through other agents’ mail, until Resume', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    const card = await queuedBehindRunningTurn('then fix the tests')
    await rig.restartHostProcess()

    await eventually(async () => expect(await rig.queuePause()).toEqual({ reason: 'restarted' }))
    const mail = rig.send('update the install docs', 'queue-if-active', {
      internal: true,
      from: MAIL
    })
    const sent = await mail.result
    expect(sent.ok && !('queued' in sent.value)).toBe(true)
    // Mail still runs past the held card, and its pending send does not hide the pause.
    await dispatched(mail.id)
    expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
    await rig.settleAccepted(mail.id, 'mail')
    expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
    expect(await rig.handoff(card)).toBeUndefined()

    expect(await rig.resume()).toMatchObject({ ok: true })
    let handedOver = ''
    await eventually(async () => {
      handedOver = await rig.handoffId(card)
    })
    await dispatched(handedOver)
    expect(await rig.queuePause()).toBeNull()
  })

  it('stays silent when only other agents’ mail is held', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    await queuedBehindRunningTurn('update the install docs', MAIL)
    await rig.restartHostProcess()

    await rig.queuePause()
    expect(await journal().queuedMessages.pauses()).toContainEqual(
      expect.objectContaining({ reason: 'restarted' })
    )
    expect(await rig.queuePause()).toBeNull()
  })
})
