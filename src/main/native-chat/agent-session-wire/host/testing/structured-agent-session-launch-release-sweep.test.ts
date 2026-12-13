import { afterEach, describe, expect, it } from 'vitest'
import { SqlAgentSessionJournal } from '../../../agent-session-journal/journal-sql-store'
import { recoverStructuredAgentSessionKeptOpen } from '../structured-agent-session-kept-at-open'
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

/** "Resume work after a restart" on, as the launch sweep only runs then. */
const RESUMING = { resumeWorkOnRestart: () => true }

describe('the launch release of what a restart held', () => {
  it('leaves a chat whose bot is paused or whose team turned bots off', async () => {
    rig = await createQueuedMessageTestRig({
      restartable: true,
      hostDeps: { resumeWorkOnRestart: (sessionId?: string) => sessionId === undefined }
    })
    const card = await restartedAndHeld()

    await releaseRestartHeldQueuesAtLaunch(rig.host, new Set())

    expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
    expect(await rig.handoff(card)).toBeUndefined()
  })

  it('leaves a chat whose setting was turned off while earlier chats opened', async () => {
    let asked = 0
    rig = await createQueuedMessageTestRig({
      restartable: true,
      // On when the launch read the chats, off by the time this one opened.
      hostDeps: {
        resumeWorkOnRestart: (sessionId?: string) => sessionId !== undefined && asked++ === 0
      }
    })
    const card = await restartedAndHeld()

    await releaseRestartHeldQueuesAtLaunch(rig.host, new Set())

    expect(asked).toBe(2)
    expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
    expect(await rig.handoff(card)).toBeUndefined()
  })

  it('leaves a chat whose workspace went to sleep while it opened', async () => {
    let asleep = false
    rig = await createQueuedMessageTestRig({
      restartable: true,
      hostDeps: {
        ...RESUMING,
        usageLimitAutoContinue: {
          isEnabled: () => false,
          isWorkspaceAsleep: () => asleep,
          subscribe: () => () => {}
        }
      }
    })
    const card = await restartedAndHeld()
    const { host } = rig
    const opening = {
      deps: host.deps,
      wakeQueuedMessages: host.wakeQueuedMessages,
      conversation: async (sessionId: string) => {
        const opened = await host.conversation(sessionId)
        asleep = true
        return opened
      }
    }

    await releaseRestartHeldQueuesAtLaunch(opening, new Set())

    expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
    expect(await rig.handoff(card)).toBeUndefined()
  })

  it('sends the person’s card through the drain and clears the pause', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true, hostDeps: RESUMING })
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
    rig = await createQueuedMessageTestRig({ restartable: true, hostDeps: RESUMING })
    const card = await restartedAndHeld()

    await releaseRestartHeldQueuesAtLaunch(rig.host, new Set([SESSION]))

    expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
    expect(await rig.handoff(card)).toBeUndefined()
  })

  it('leaves a chat whose close holds the person’s card', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true, hostDeps: RESUMING })
    const card = await queuedBehindRunningTurn('then fix the tests')
    await rig.host.close(SESSION, 'user-close')
    await rig.restartHostProcess()
    await rig.host.conversation(SESSION)

    await releaseRestartHeldQueuesAtLaunch(rig.host, new Set())

    expect(await rig.queuePause()).not.toBeNull()
    expect(await rig.handoff(card)).toBeUndefined()
  })
})

describe('a kept agent found gone', () => {
  it('leaves what its cut turn held to the person', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true, hostDeps: RESUMING })
    const card = await queuedBehindRunningTurn('then fix the tests')
    const journal = rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
    if (!(journal instanceof SqlAgentSessionJournal)) {
      throw new Error('expected the SQL journal')
    }

    // What the reconciler's settle runs once the kept generation is gone; its turn never ended.
    await recoverStructuredAgentSessionKeptOpen(journal, 1, journal.cursor().sequence + 1)

    expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
    expect(await rig.handoff(card)).toBeUndefined()
  })
})
