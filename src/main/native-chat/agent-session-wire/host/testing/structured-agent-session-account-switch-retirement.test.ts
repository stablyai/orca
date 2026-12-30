import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { releaseIdleChatsOnOtherAccount } from '../structured-agent-session-account-switch'
import { moveChatsToSelectedAccount } from '../structured-agent-session-saved-account-switch'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

async function idleSavedAccountChat() {
  await rig?.dispose()
  let selected = 'account-a'
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    accountKey: () => selected
  })
  rig = current
  await current.settleAccepted(await current.workingSend(), 'one')
  await eventually(() => {
    const { conversationDelivery, sessions } = current.host.collaboratorsForTests()
    expect(conversationDelivery.loop.isRunning(SESSION)).toBe(false)
    expect(sessions.get(SESSION)?.activityRead).toBeUndefined()
  })
  return {
    rig: current,
    child: () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child,
    select: (key: string) => {
      selected = key
    },
    moveChats: () => releaseIdleChatsOnOtherAccount(current.host, 'claude', () => true),
    sendAfterStop: async (text = 'and then?') => {
      const fence = current.store.getConversation(SESSION)!.currentFence
      const { id, result } = current.send(text, undefined, { fence })
      expect(await result).toMatchObject({ ok: true })
      await eventually(async () =>
        expect((await current.submission(id))?.handedOverAt).toBeDefined()
      )
    }
  }
}

it('does not lose a turn-completion edge that lands while the initial switch check reads work', async () => {
  const chat = await idleSavedAccountChat()
  const running = chat.child()!
  const journal = chat.rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  chat.rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'racing-turn' },
      { kind: 'turn', turnId: 'racing-turn', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await chat.rig.host.flushStreamedEvents(SESSION)

  // Complete the turn during the initial switch's currentWorkOnce read so that read sees the move and defers.
  let racedOnce = false
  const readWork = journal.reads.work
  journal.reads.work = async (request) => {
    const answer = await readWork(request)
    if (request.operation.kind === 'child-work' && !racedOnce) {
      racedOnce = true
      await journal.appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: 'racing-turn' },
        {
          kind: 'turn',
          turnId: 'racing-turn',
          state: 'completed',
          outcome: 'success',
          completedAt: NOW + 3
        },
        { fence: running.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    return answer
  }

  chat.select('account-b')
  await chat.moveChats()
  await eventually(() => expect(chat.child()).toBeNull())
})

it('keeps the idle command without writing a turn notice when an account is picked', async () => {
  const chat = await idleSavedAccountChat()
  const { host } = chat.rig
  host.deps.adapter.usageLimitWork = () => ({ command: true, schedule: true })
  const child = chat.child()!
  chat.select('account-b')
  const selection = { target: () => 'account-b', email: (key: string) => key }
  await moveChatsToSelectedAccount(host, 'claude', selection, () => true)
  expect(chat.child()).toBe(child)
  const history = await host.history({ sessionId: SESSION, direction: 'tail' })
  expect(
    history.ok &&
      history.page.items.filter(
        ({ body }) => body.kind === 'status' && body.providerFrame?.kind === 'notice:account-switch'
      )
  ).toEqual([])
  await chat.sendAfterStop()
  expect(chat.child()?.accountKey).toBe('account-b')
})
