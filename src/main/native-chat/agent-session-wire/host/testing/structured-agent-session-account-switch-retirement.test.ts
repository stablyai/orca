import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { releaseIdleChatsOnOtherAccount } from '../structured-agent-session-account-switch'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { messageWords } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

it('hands a settled background task to the successor once when a stale gateway cannot take a wake-up', async () => {
  let stale = false
  const finished = childRecord({ id: 'bg', kind: 'command', state: 'done', settledAt: NOW + 10 })
  const delivered: string[] = []
  const current = await createQueuedMessageTestRig({
    restartable: true,
    hostDeps: {
      statusSink: {
        publish: () => {},
        forget: () => {},
        readChildWork: () => (stale ? [finished] : [])
      }
    },
    wrapAdapter: (adapter) => ({
      ...adapter,
      skipSettledWake: () => stale,
      keptLaunchOutgrown: async (_id, _changed, owesWork) =>
        stale && (await owesWork()) ? ('pending' as const) : stale,
      acquire: (input) => {
        stale = false
        return adapter.acquire(input)
      },
      dispatch: (input) => {
        delivered.push(stale ? 'stale route' : messageWords(input.body))
        return adapter.dispatch(input)
      }
    })
  })
  rig = current
  await current.settleAccepted(await current.workingSend(), 'initial')
  stale = true
  const first = await current.workingSend()
  await current.host.settleLateDispatch({
    sessionId: SESSION,
    clientMessageId: first,
    state: 'rejected',
    ...agentSessionFailureWords(
      agentSessionFailureFact('notDelivered', { neverReachedAgent: true }),
      {
        surface: 'rejection'
      }
    )
  })
  expect(delivered[1]).toMatch(/background work[\s\S]+work on this/i)
  const next = () =>
    current.workingSend({ fence: current.store.getConversation(SESSION)!.currentFence })
  await current.settleAccepted(await next(), 'replacement')
  expect(delivered[2]).toBe(delivered[1])
  await next()
  expect(delivered[3]).toBe('work on this')
})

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

it('retires a busy saved-account child once its running turn settles, unless selection switched back', async () => {
  const chat = await idleSavedAccountChat()
  const running = chat.child()!
  const journal = chat.rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  chat.rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'busy-turn' },
      { kind: 'turn', turnId: 'busy-turn', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await chat.rig.host.flushStreamedEvents(SESSION)

  chat.select('account-b')
  await chat.moveChats()
  expect(chat.child()).toBe(running)

  await journal.appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 'busy-turn' },
    {
      kind: 'turn',
      turnId: 'busy-turn',
      state: 'completed',
      outcome: 'success',
      completedAt: NOW + 1
    },
    { fence: running.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await eventually(() => expect(chat.child()).toBeNull())

  // Control: switching back to the child's account before the turn finishes keeps it alive.
  await chat.sendAfterStop('start on b')
  const onB = chat.child()!
  expect(onB.accountKey).toBe('account-b')
  chat.rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'switch-back-turn' },
      { kind: 'turn', turnId: 'switch-back-turn', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await chat.rig.host.flushStreamedEvents(SESSION)
  chat.select('account-a')
  await chat.moveChats()
  chat.select('account-b')
  await chat.moveChats()
  await journal.appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 'switch-back-turn' },
    {
      kind: 'turn',
      turnId: 'switch-back-turn',
      state: 'completed',
      outcome: 'success',
      completedAt: NOW + 2
    },
    { fence: onB.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await chat.rig.host.serialize(SESSION, async () => {})
  expect(chat.child()).toBe(onB)
})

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

it('retires a child that was still starting when an account switch arrived once it becomes ready', async () => {
  await rig?.dispose()
  let selected = 'account-a'
  const openGate = Promise.withResolvers<void>()
  const openReached = Promise.withResolvers<void>()
  let holdFirstOpen = true
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    accountKey: () => selected,
    wrapAdapter: (adapter) => ({
      ...adapter,
      open: async (input) => {
        if (holdFirstOpen) {
          holdFirstOpen = false
          openReached.resolve()
          await openGate.promise
        }
        return adapter.open(input)
      }
    })
  })
  rig = current
  const child = () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child

  await openReached.promise
  try {
    expect(child()?.phase).toBe('starting')
    expect(child()?.accountKey).toBe('account-a')

    selected = 'account-b'
    await releaseIdleChatsOnOtherAccount(current.host, 'claude', () => true)
    expect(child()?.phase).toBe('starting')

    openGate.resolve()
    await eventually(() => expect(child()).toBeNull())
  } finally {
    openGate.resolve()
  }
})

it('retires a child whose acquire was in flight when an account switch arrived once it becomes ready', async () => {
  await rig?.dispose()
  let selected = 'account-a'
  const acquireGate = Promise.withResolvers<void>()
  const acquireReached = Promise.withResolvers<void>()
  let holdSecondAcquire = false
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    accountKey: () => selected,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        const captured = selected
        if (holdSecondAcquire) {
          holdSecondAcquire = false
          acquireReached.resolve()
          await acquireGate.promise
        }
        const acquired = await adapter.acquire(input)
        return { ...acquired, accountKey: captured }
      }
    })
  })
  rig = current
  const child = () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child
  await eventually(() => expect(child()?.phase).toBe('ready'))

  await current.host.close(SESSION, 'evict')
  expect(child()).toBeUndefined()
  holdSecondAcquire = true
  const fence = current.store.getConversation(SESSION)!.currentFence
  const attach = current.host.attach(
    { callerKey: 'test-caller' },
    hostTestAttachParams(fence, {
      provider: 'claude',
      agent: 'claude',
      accountHome: current.store.getRecord(SESSION)!.accountHome,
      providerHandle: undefined
    })
  )
  await acquireReached.promise
  try {
    expect(child()).toBeNull()
    expect(current.host.loadedSessionIds()).toEqual([])
    expect(current.host.startingSessionIds()).toEqual([SESSION])

    selected = 'account-b'
    const moving = releaseIdleChatsOnOtherAccount(current.host, 'claude', () => true)
    acquireGate.resolve()
    const [attached] = await Promise.all([attach, moving])
    expect(attached).toMatchObject({ ok: true })
    await eventually(() => expect(child()).toBeNull())
  } finally {
    acquireGate.resolve()
  }
})
