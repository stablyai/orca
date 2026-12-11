import { afterEach, describe, expect, it } from 'vitest'
import { releaseRestartHeldQueuesAtLaunch } from '../../../../runtime/agent-session/lifecycle/structured-agent-session-launch-release-sweep'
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

// What a restart alone held goes at launch, through the restarted host's own drain; a chat the
// launch already handled, or one whose close still holds the person's cards, keeps its hold.
let rig: QueuedMessageTestRig

afterEach(() => rig.dispose())

/** Queues `text` behind a running turn and returns the card id. */
async function queuedBehindRunningTurn(text: string): Promise<string> {
  const working = await rig.workingSend()
  await rig.settleAccepted(working, 'working')
  await rig.journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${working}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${working}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(working),
      state: 'running'
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const result = await rig.send(text, 'queue-if-active').result
  if (!result.ok || !('queued' in result.value)) {
    throw new Error(`expected a queued card, got ${JSON.stringify(result)}`)
  }
  return result.value.queued.messageId
}

async function dispatched(id: string) {
  await eventually(async () => {
    if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      rig.proveOpen()
    }
    expect(rig.dispatch.mock.calls.some(([call]) => call.clientMessageId === id)).toBe(true)
  })
}

async function restartedAndHeld(): Promise<string> {
  const card = await queuedBehindRunningTurn('then fix the tests')
  await rig.restartHostProcess()
  await eventually(async () => expect(await rig.queuePause()).toEqual({ reason: 'restarted' }))
  return card
}

describe('the launch release of what a restart held', () => {
  it('sends the person’s card through the drain and clears the pause', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    const card = await restartedAndHeld()

    await releaseRestartHeldQueuesAtLaunch(rig.host, new Set())

    let handedOver = ''
    await eventually(async () => {
      handedOver = await rig.handoffId(card)
    })
    await dispatched(handedOver)
    expect(await rig.queuePause()).toBeNull()
  })

  it('leaves a chat the launch already handled', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    const card = await restartedAndHeld()

    await releaseRestartHeldQueuesAtLaunch(rig.host, new Set([SESSION]))

    expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
    expect(await rig.handoff(card)).toBeUndefined()
  })

  it('leaves a chat whose close holds the person’s card', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    const card = await queuedBehindRunningTurn('then fix the tests')
    await rig.host.close(SESSION, 'user-close')
    await rig.restartHostProcess()
    await rig.host.conversation(SESSION)

    await releaseRestartHeldQueuesAtLaunch(rig.host, new Set())

    expect(await rig.queuePause()).not.toBeNull()
    expect(await rig.handoff(card)).toBeUndefined()
  })
})
