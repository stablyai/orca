import { afterEach, expect, it, vi } from 'vitest'
import type { AgentChildWorkEvidence } from '../../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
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
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { releaseIdleChatsOnOtherAccount } from '../structured-agent-session-account-switch'
import {
  moveChatsToSelectedAccount,
  noteChatNotMovedToAccount
} from '../structured-agent-session-saved-account-switch'
import { readAgentAccountSwitchFrame } from '../../../../../shared/native-chat/transcript/notices/agent-account-switch-notice'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { StructuredAgentSessionInputNotAdmitted } from '../../delivery/structured-agent-session-input-admission'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

const home = (path: string) => ({ variable: 'CLAUDE_CONFIG_DIR', path })
const settledTask = () =>
  childRecord({ id: 'task-a', kind: 'command', state: 'done', settledAt: NOW + 60_000 })

/** A Claude chat (a bot's Chat, as the host sees it) with one finished turn on account A. Its agent
 *  launches under whichever folder is selected when it starts; the selection lookup captures the
 *  folder first and may then be held, as the real one waits on file reads. */
async function idleClaudeChat(autoContinueClock?: () => number, hasOpenDispatch?: () => boolean) {
  await rig?.dispose()
  let selected = '/homes/a'
  let held: { gate: Promise<void>; reached: () => void } | null = null
  let childWork: AgentChildWorkView[] = []
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...(autoContinueClock
      ? {
          now: autoContinueClock,
          usageLimitAutoContinue: {
            isEnabled: () => true,
            isWorkspaceAsleep: () => false,
            subscribe: () => () => {}
          }
        }
      : {}),
    acquiredAccountHome: () => home(selected),
    hostDeps: {
      statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork },
      ...(hasOpenDispatch ? { hasOpenDispatch } : {})
    }
  })
  rig = current
  current.host.deps.launchAccountHome = async () => {
    const captured = home(selected)
    if (held) {
      held.reached()
      await held.gate
    }
    return captured
  }
  await current.settleAccepted(await current.workingSend(), 'one')
  // Idle: delivery and its trailing activity read have finished, so a switch starts from quiet state.
  await eventually(() => {
    const { conversationDelivery, sessions } = current.host.collaboratorsForTests()
    expect(conversationDelivery.loop.isRunning(SESSION)).toBe(false)
    expect(sessions.get(SESSION)?.activityRead).toBeUndefined()
  })
  const journal = () => current.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  return {
    rig: current,
    child: () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child,
    conversation: () => current.store.getRecord(SESSION)?.providerHandleChain.at(-1)?.handle,
    select: (path: string) => {
      selected = path
    },
    /** What the switch's listener does for this host's chats, told of a selection still committed
     *  while `committed` says so. */
    moveChats: (committed: () => boolean = () => true) =>
      releaseIdleChatsOnOtherAccount(current.host, 'claude', committed),
    /** Holds the selection lookup once it captured its folder; `parked` settles when it has. */
    holdLookup: () => {
      const gate = Promise.withResolvers<void>()
      const parked = Promise.withResolvers<void>()
      held = { gate: gate.promise, reached: parked.resolve }
      return {
        parked: parked.promise,
        release: () => {
          held = null
          gate.resolve()
        }
      }
    },
    childWork: (next: AgentChildWorkView[]) => {
      childWork = next
    },
    /** The agent's last turn ended on its account's usage limit. */
    hitUsageLimit: () =>
      appendUsageLimitedTurn(journal(), {
        fence: 1,
        resetsAt: NOW + 60_001,
        name: 'spent',
        at: NOW + 1
      }),
    journal,
    openTurn: async () => {
      current
        .providerEvents()
        .appendItem(
          { provider: 'claude', sessionId: THREAD, uuid: 'working' },
          { kind: 'turn', turnId: 'working', state: 'running' },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
      await current.host.flushStreamedEvents(SESSION)
    },
    /** A send after the stop, on the fence it left, as a chat view or a bot's dispatch reads it. */
    sendAfterStop: async () => {
      const fence = current.store.getConversation(SESSION)!.currentFence
      const { id, result } = current.send('and then?', undefined, { fence })
      expect(await result).toMatchObject({ ok: true })
      await eventually(async () =>
        expect((await current.submission(id))?.handedOverAt).toBeDefined()
      )
    }
  }
}

it('stops an idle chat agent on the outgoing account at the switch, then resumes its conversation on the new one', async () => {
  const chat = await idleClaudeChat()
  const conversation = chat.conversation()
  expect(chat.child()?.accountHome).toEqual(home('/homes/a'))

  chat.select('/homes/b')
  await chat.moveChats()
  // Before any send: the process that held the old account is gone.
  expect(chat.child()).toBeNull()

  const starts = chat.rig.starts.mock.calls.length
  await chat.sendAfterStop()
  expect(chat.rig.starts.mock.calls.length).toBe(starts + 1)
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(chat.conversation()).toEqual(conversation)
})

it('lets a running turn finish on its account', async () => {
  const chat = await idleClaudeChat()
  await chat.rig.workingSend()
  await chat.openTurn()
  const running = chat.child()
  chat.select('/homes/b')
  await chat.moveChats()
  expect(chat.child()).toBe(running)
  expect(chat.rig.closeSession).not.toHaveBeenCalled()
})

it('keeps an agent that owes its lead a wake-up when its last turn ended normally', async () => {
  const chat = await idleClaudeChat()
  const waiting = chat.child()
  chat.childWork([settledTask()])
  chat.select('/homes/b')
  await chat.moveChats()
  expect(chat.child()).toBe(waiting)
  expect(chat.rig.closeSession).not.toHaveBeenCalled()
})

it('keeps an agent that owes a wake-up even when a usage limit ended its last turn', async () => {
  const chat = await idleClaudeChat()
  const waiting = chat.child()
  chat.childWork([settledTask()])
  // A resumed agent is not reliably handed a finished task's result, so the wake-up keeps it.
  await chat.hitUsageLimit()
  chat.select('/homes/b')
  await chat.moveChats()
  expect(chat.child()).toBe(waiting)
  expect(chat.rig.closeSession).not.toHaveBeenCalled()
})

/** A limited chat whose agent, while `open()` says so, holds work no send would replace it over. */
async function limitedChatMovingToB(hasOpenDispatch?: () => boolean) {
  let clock = NOW
  const chat = await idleClaudeChat(() => clock, hasOpenDispatch)
  await chat.rig.store.setSessionTabVisibility(SESSION, true)
  await chat.hitUsageLimit()
  const open = vi.fn(() => false)
  chat.rig.host.deps.adapter.holdsDispatch = open
  chat.select('/homes/b')
  return {
    chat,
    open,
    advance: (ms: number) => {
      clock += ms
    },
    hostSends: async () =>
      (await chat.journal().reads.pendingSubmissions()).filter((s) => s.origin === 'host')
  }
}

it('holds automatic continuation on the limited account while its agent has open work', async () => {
  const { chat, open, advance, hostSends } = await limitedChatMovingToB()
  const { host } = chat.rig
  const conversation = chat.conversation()
  open.mockReturnValue(true)
  advance(20_000)

  await host.usageLimitContinue.tick()
  const schedule = await host.readUsageLimitContinue(SESSION)
  expect(schedule).toMatchObject({ resetsAt: NOW + 60_001, state: 'scheduled' })
  expect(schedule?.continueAt).toBeUndefined()

  advance(15_000)
  await host.usageLimitContinue.tick()
  expect(await hostSends()).toEqual([])
  expect(chat.child()?.accountHome).toEqual(home('/homes/a'))

  open.mockReturnValue(false)
  await host.usageLimitContinue.tick()
  advance(15_000)
  await host.usageLimitContinue.tick()
  await eventually(() => expect(chat.child()?.accountHome).toEqual(home('/homes/b')))
  expect(chat.conversation()).toEqual(conversation)
})

it('defers an early continuation when the agent opens work after the pass that freed it', async () => {
  const { chat, open, advance, hostSends } = await limitedChatMovingToB()
  const { host } = chat.rig
  advance(20_000)
  await host.usageLimitContinue.tick()
  expect((await host.readUsageLimitContinue(SESSION))?.continueAt).toBe(NOW + 20_000)

  advance(15_000)
  open.mockClear()
  // The pass still finds the agent free; the check just before the send does not.
  open.mockReturnValueOnce(false).mockReturnValue(true)
  await host.usageLimitContinue.tick()
  expect(await hostSends()).toEqual([])
  expect(open).toHaveBeenCalledTimes(2)
  expect(chat.child()?.accountHome).toEqual(home('/homes/a'))
})

it('does not hold the move on a wake-up the limited agent may never run', async () => {
  const { chat, advance } = await limitedChatMovingToB()
  const { host } = chat.rig
  chat.childWork([{ ...settledTask(), settledAt: NOW + 2 }])
  advance(20_000)

  await host.usageLimitContinue.tick()
  expect((await host.readUsageLimitContinue(SESSION))?.continueAt).toBe(NOW + 20_000)
})

it('keeps the agent when the selection changes again while its lookup waits', async () => {
  const chat = await idleClaudeChat()
  const idle = chat.child()
  let revision = 1
  chat.select('/homes/b')
  const lookup = chat.holdLookup()
  const told = revision
  const moving = chat.moveChats(() => revision === told)
  await lookup.parked
  // The lookup already captured B; B-to-A commits before it answers.
  chat.select('/homes/a')
  revision += 1
  lookup.release()
  await moving
  expect(chat.child()).toBe(idle)
  expect(chat.rig.closeSession).not.toHaveBeenCalled()
})

it('keeps the agent when the lookup read a selection that was still pending and then rolled back', async () => {
  const chat = await idleClaudeChat()
  const idle = chat.child()
  let pending = false
  // An earlier switch's run reads while a later select to B is saved but not yet in effect.
  pending = true
  chat.select('/homes/b')
  const lookup = chat.holdLookup()
  const moving = chat.moveChats(() => !pending)
  await lookup.parked
  // That select fails and restores A; its own recheck run follows.
  chat.select('/homes/a')
  lookup.release()
  await moving
  pending = false
  expect(chat.child()).toBe(idle)
  await chat.moveChats()
  expect(chat.child()).toBe(idle)
  expect(chat.rig.closeSession).not.toHaveBeenCalled()
})

it('keeps the agent when its provider opens a turn while the lookup waits', async () => {
  const chat = await idleClaudeChat()
  const idle = chat.child()
  chat.select('/homes/b')
  const lookup = chat.holdLookup()
  const moving = chat.moveChats()
  await lookup.parked
  // A task notification wakes the lead before the lookup answers.
  await chat.openTurn()
  lookup.release()
  await moving
  expect(chat.child()).toBe(idle)
  expect(chat.rig.closeSession).not.toHaveBeenCalled()
})

it('keeps an agent a send already replaced on the new account', async () => {
  const chat = await idleClaudeChat()
  chat.select('/homes/b')
  await chat.rig.settleAccepted(await chat.rig.workingSend(), 'two')
  const replaced = chat.child()
  expect(replaced?.accountHome).toEqual(home('/homes/b'))
  const closes = chat.rig.closeSession.mock.calls.length
  await chat.moveChats()
  expect(chat.child()).toBe(replaced)
  expect(chat.rig.closeSession.mock.calls.length).toBe(closes)
})

it("keeps the agent when its provider's new turn has not reached the journal yet", async () => {
  const chat = await idleClaudeChat()
  const idle = chat.child()
  const journal = chat.journal()
  // The provider opens a turn on its own; its write into the journal is held before it commits.
  const write = Promise.withResolvers<void>()
  const appendSteps = journal.appendSteps.bind(journal)
  journal.appendSteps = async (...steps) => {
    await write.promise
    return appendSteps(...steps)
  }
  chat.rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'autonomous' },
      { kind: 'turn', turnId: 'autonomous', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  try {
    chat.select('/homes/b')
    let settled = false
    const moved = chat.moveChats().then(() => {
      settled = true
    })
    // A stop here could wait on the held write: look once the check ended or marked the agent.
    await vi.waitFor(() => expect(settled || chat.child()?.close !== undefined).toBe(true))
    void moved
    expect(chat.child()).toBe(idle)
    expect(chat.child()?.close).toBeUndefined()
    expect(chat.rig.closeSession).not.toHaveBeenCalled()
  } finally {
    write.resolve()
  }
  await chat.rig.host.flushStreamedEvents(SESSION)
})

it('keeps the agent when the journal moves under its work read, without holding up a send', async () => {
  const chat = await idleClaudeChat()
  const idle = chat.child()
  const journal = chat.journal()
  // Every early child-work read sees the journal move under it, as provider output streaming in does.
  let moving = 0
  const work = journal.reads.work
  journal.reads.work = async (request) => {
    const answer = await work(request)
    if (request.operation.kind === 'child-work' && moving > 0) {
      moving -= 1
      await journal.appendItem(
        { provider: 'orca', clientMessageId: `streamed-${moving}` },
        {
          kind: 'status',
          ...agentSessionFailureWords(agentSessionFailureFact('providerRetrying'), {
            surface: 'row'
          })
        },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    return answer
  }
  chat.select('/homes/b')
  const lookup = chat.holdLookup()
  const moved = chat.moveChats()
  await lookup.parked
  // The host's own activity reads retry on each move: let them finish so the moves reach the check.
  await chat.rig.host.collaboratorsForTests().sessions.get(SESSION)?.activityRead
  moving = 20
  lookup.release()
  await moved
  // Uncertain evidence keeps the agent; the check does not wait for the journal to settle.
  expect(chat.child()).toBe(idle)
  expect(chat.rig.closeSession).not.toHaveBeenCalled()
  const { result } = chat.rig.send('meanwhile')
  expect(await result).toMatchObject({ ok: true })
})

it('asks only whether a send is queued, without reading the recoverable sends', async () => {
  const chat = await idleClaudeChat()
  const journal = chat.journal()
  const input = vi.spyOn(journal.reads, 'input')
  // A selection that changes nothing for this chat: the check runs and stops nothing, so every
  // read seen here is its own.
  const idle = chat.child()
  await chat.moveChats()
  const asked = input.mock.calls.map(([operation]) => operation.kind)
  expect(asked).toContain('first-queued')
  expect(asked).not.toContain('recoverable-submissions')
  expect(chat.child()).toBe(idle)
})

it('keeps the agent when a background task settles after its check, before it is marked closing', async () => {
  const chat = await idleClaudeChat()
  const idle = chat.child()
  // The task's result reaches the chat's child-work status (no journal row) as the stop begins.
  const requireWritableRecord = chat.rig.store.requireWritableRecord.bind(chat.rig.store)
  vi.spyOn(chat.rig.store, 'requireWritableRecord').mockImplementation((sessionId) => {
    chat.childWork([settledTask()])
    return requireWritableRecord(sessionId)
  })
  chat.select('/homes/b')
  await chat.moveChats()
  expect(chat.child()).toBe(idle)
  expect(chat.child()?.close).toBeUndefined()
  expect(chat.rig.closeSession).not.toHaveBeenCalled()
})

/** An idle chat whose agent keeps one home, telling saved accounts apart only by the key each
 *  start records (agy's accounts swap one login inside that home). */
async function idleChatOnSavedAccount(options?: { hasOpenDispatch?: () => boolean }) {
  await rig?.dispose()
  let selected = 'account-a'
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    accountKey: () => selected,
    ...(options?.hasOpenDispatch ? { hostDeps: { hasOpenDispatch: options.hasOpenDispatch } } : {})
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

it('stops an idle agent that launched on another saved account in the same home, and keeps one on the selected account', async () => {
  const chat = await idleChatOnSavedAccount()
  const idle = chat.child()
  expect(idle?.accountKey).toBe('account-a')
  expect(idle?.accountHome).toBeUndefined()

  await chat.moveChats()
  expect(chat.child()).toBe(idle)

  chat.select('account-b')
  await chat.moveChats()
  expect(chat.child()).toBeNull()
})

it("replaces an agent on another saved account at the next send's handover", async () => {
  const chat = await idleChatOnSavedAccount()
  const starts = chat.rig.starts.mock.calls.length
  chat.select('account-b')
  await chat.rig.settleAccepted(await chat.rig.workingSend(), 'two')
  expect(chat.rig.starts.mock.calls.length).toBe(starts + 1)
  expect(chat.child()?.accountKey).toBe('account-b')
})

it('keeps a chat a failed move held back on its account at each send, and moves it at the first send after agy holds the selected one', async () => {
  await rig?.dispose()
  let selected = 'account-a'
  // In memory only: a launch, listing, restore or the switch itself found agy's login on it.
  let held = false
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    accountKey: () => selected,
    launchAccountKey: () => (held ? null : selected)
  })
  rig = current
  await current.settleAccepted(await current.workingSend(), 'one')
  const child = () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child
  const starts = current.starts.mock.calls.length
  selected = 'account-b'
  held = true

  await current.settleAccepted(await current.workingSend(), 'two')
  await current.settleAccepted(await current.workingSend(), 'three')
  expect(current.starts.mock.calls.length).toBe(starts)
  expect(child()?.accountKey).toBe('account-a')

  held = false
  await current.settleAccepted(await current.workingSend(), 'four')
  expect(current.starts.mock.calls.length).toBe(starts + 1)
  expect(child()?.accountKey).toBe('account-b')
})

it('lets a running turn finish on its saved account, and keeps one note in the chat that follows the selection', async () => {
  const chat = await idleChatOnSavedAccount()
  await chat.rig.workingSend()
  chat.rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'working' },
      { kind: 'turn', turnId: 'working', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await chat.rig.host.flushStreamedEvents(SESSION)
  const running = chat.child()
  const journal = chat.rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  const appended = vi.spyOn(journal, 'appendItem')
  const removed = vi.spyOn(journal, 'appendTombstone')
  const select = async (key: string) => {
    chat.select(key)
    await moveChatsToSelectedAccount(
      chat.rig.host,
      'claude',
      { target: () => key, email: (account) => `${account}@example.com` },
      () => true
    )
  }
  await select('account-b')
  await select('account-c')
  expect(chat.child()).toBe(running)
  const notes = appended.mock.calls.flatMap(([identity, body]) =>
    body.kind === 'status' ? [[identity, readAgentAccountSwitchFrame(body.providerFrame)]] : []
  )
  expect(notes.map(([, note]) => note)).toEqual([
    { from: 'account-a@example.com', to: 'account-b@example.com' },
    { from: 'account-a@example.com', to: 'account-c@example.com' }
  ])
  // Revised in place, then gone once the selection is back on the account the turn runs on.
  expect(notes[1]![0]).toEqual(notes[0]![0])
  expect(removed).not.toHaveBeenCalled()
  await select('account-a')
  expect(removed.mock.calls.map(([identity]) => identity)).toEqual([notes[0]![0]])

  appended.mockClear()
  const unlabeled = { target: () => 'account-b', email: () => null }
  await moveChatsToSelectedAccount(chat.rig.host, 'claude', unlabeled, () => true)
  // Padding alone would push the frame past its 16 KiB bound.
  const reason = `${' '.repeat(16 * 1024)}R\n`
  await noteChatNotMovedToAccount(chat.rig.host, { sessionId: SESSION, to: null, reason })
  const frames = appended.mock.calls.map(
    ([, body]) => body.kind === 'status' && readAgentAccountSwitchFrame(body.providerFrame)
  )
  const selected = { to: 'the selected account', toUnknown: true }
  expect(frames).toEqual([
    { ...selected, from: 'the previous account', fromUnknown: true },
    { ...selected, reason: 'R' }
  ])
})

it('replaces an idle agent whose latest turn hit a usage limit on the next send, even with no saved account selected', async () => {
  await rig?.dispose()
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    accountKey: () => ''
  })
  rig = current
  await current.settleAccepted(await current.workingSend(), 'one')
  const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
  const limitedFence = session.child!.fence
  await appendUsageLimitedTurn(session.journal, { fence: limitedFence, resetsAt: NOW + 60_000 })
  const starts = current.starts.mock.calls.length

  await current.settleAccepted(await current.workingSend(), 'retry')
  expect(current.starts.mock.calls.length).toBe(starts + 1)
  expect(session.child!.fence).toBeGreaterThan(limitedFence)

  await session.journal.appendItem(
    { provider: 'orca', clientMessageId: 'recovered' },
    { kind: 'turn', turnId: 'recovered', state: 'completed', outcome: 'success', completedAt: NOW },
    { fence: session.child!.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await current.settleAccepted(await current.workingSend(), 'follow-up')
  expect(current.starts.mock.calls.length).toBe(starts + 1)
})

it('evicts an idle saved-account worker with an open dispatch on account switch without writing a turn notice', async () => {
  const chat = await idleChatOnSavedAccount({ hasOpenDispatch: () => true })
  const journal = chat.rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  await appendUsageLimitedTurn(journal, {
    fence: chat.child()!.fence,
    resetsAt: NOW + 60_001,
    name: 'spent',
    at: NOW + 1
  })
  const appended = vi.spyOn(journal, 'appendItem')
  const starts = chat.rig.starts.mock.calls.length

  chat.select('account-b')
  await moveChatsToSelectedAccount(
    chat.rig.host,
    'claude',
    { target: () => 'account-b', email: (account) => `${account}@example.com` },
    () => true
  )

  expect(chat.child()).toBeNull()
  const switchNotes = appended.mock.calls.filter(
    ([, body]) => body.kind === 'status' && readAgentAccountSwitchFrame(body.providerFrame) !== null
  )
  expect(switchNotes).toEqual([])

  await chat.sendAfterStop('Continue where you left off.')
  expect(chat.rig.starts.mock.calls.length).toBe(starts + 1)
  expect(chat.child()?.accountKey).toBe('account-b')
})

it('replaces a saved-account worker with an open dispatch at the next send handover after its running turn settles', async () => {
  const chat = await idleChatOnSavedAccount({ hasOpenDispatch: () => true })
  const running = chat.child()!
  const journal = chat.rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  chat.rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'working' },
      { kind: 'turn', turnId: 'working', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await chat.rig.host.flushStreamedEvents(SESSION)

  chat.select('account-b')
  await moveChatsToSelectedAccount(
    chat.rig.host,
    'claude',
    { target: () => 'account-b', email: (account) => `${account}@example.com` },
    () => true
  )
  expect(chat.child()).toBe(running)

  await journal.appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 'working' },
    {
      kind: 'turn',
      turnId: 'working',
      state: 'completed',
      outcome: 'failure',
      completedAt: NOW + 1
    },
    { fence: running.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )

  const starts = chat.rig.starts.mock.calls.length
  await chat.sendAfterStop('Continue where you left off.')
  expect(chat.rig.starts.mock.calls.length).toBe(starts + 1)
  expect(chat.child()?.accountKey).toBe('account-b')
})

it('does not hold automatic continuation on the limited account solely because hasOpenDispatch is true', async () => {
  const { chat, advance } = await limitedChatMovingToB(() => true)
  const { host } = chat.rig
  const conversation = chat.conversation()
  advance(20_000)

  await host.usageLimitContinue.tick()
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({
    resetsAt: NOW + 60_001,
    state: 'scheduled',
    continueAt: NOW + 20_000
  })

  advance(15_000)
  await host.usageLimitContinue.tick()
  await eventually(() => expect(chat.child()?.accountHome).toEqual(home('/homes/b')))
  expect(chat.conversation()).toEqual(conversation)
})

it('re-checks the selected account at handover when a switch lands after prepare', async () => {
  const chat = await idleClaudeChat()
  const oldChild = chat.child()!
  const starts = chat.rig.starts.mock.calls.length
  const dispatchesBefore = chat.rig.dispatch.mock.calls.length
  const lookup = chat.holdLookup()

  const sent = chat.rig.send('Cross-switch send')
  await lookup.parked
  chat.select('/homes/b')
  const move = chat.moveChats()
  lookup.release()

  expect(await sent.result).toMatchObject({ ok: true })
  await move
  await eventually(() =>
    expect(chat.rig.dispatch.mock.calls.slice(dispatchesBefore)).toHaveLength(1)
  )

  const [delivered] = chat.rig.dispatch.mock.calls.slice(dispatchesBefore)
  expect(chat.rig.starts.mock.calls.length).toBe(starts + 1)
  expect(chat.child()).not.toBe(oldChild)
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(delivered![0].fence).toBe(chat.child()!.fence)
  expect(delivered![0].fence).not.toBe(oldChild.fence)
})

it('re-checks the selected account after pre-dispatch checkpoint capture when a switch lands during capture', async () => {
  const chat = await idleClaudeChat()
  const oldChild = chat.child()!
  const starts = chat.rig.starts.mock.calls.length
  const dispatchesBefore = chat.rig.dispatch.mock.calls.length

  const captureEntered = Promise.withResolvers<void>()
  const releaseCapture = Promise.withResolvers<void>()
  let holdOnce = true
  chat.rig.host.deps.resolveWorkspacePath = async () => {
    if (holdOnce) {
      holdOnce = false
      captureEntered.resolve()
      await releaseCapture.promise
    }
    return ''
  }

  const sent = chat.rig.send('Switch during checkpoint capture')
  await captureEntered.promise
  chat.select('/homes/b')
  const move = chat.moveChats()
  releaseCapture.resolve()

  expect(await sent.result).toMatchObject({ ok: true })
  await move
  await eventually(() =>
    expect(chat.rig.dispatch.mock.calls.slice(dispatchesBefore)).toHaveLength(1)
  )

  const [delivered] = chat.rig.dispatch.mock.calls.slice(dispatchesBefore)
  expect(chat.rig.starts.mock.calls.length).toBe(starts + 1)
  expect(chat.child()).not.toBe(oldChild)
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(delivered![0].fence).toBe(chat.child()!.fence)
  expect(delivered![0].fence).not.toBe(oldChild.fence)
})

it('re-checks the selected account at final admission right before enqueue when a switch lands after capture', async () => {
  const chat = await idleClaudeChat()
  const oldChild = chat.child()!
  const starts = chat.rig.starts.mock.calls.length
  const dispatchesBefore = chat.rig.dispatch.mock.calls.length
  const admittedFences: number[] = []
  let switchedBeforeAdmission = false

  chat.rig.dispatch.mockImplementation(async (input) => {
    if (!switchedBeforeAdmission) {
      switchedBeforeAdmission = true
      chat.select('/homes/b')
      await chat.moveChats()
    }
    const admission = await input.admitFreshInput?.(
      () => ({ kind: 'sent', response: Promise.resolve() }),
      input.signal,
      'steer'
    )
    if (admission && admission.kind !== 'sent') {
      throw new StructuredAgentSessionInputNotAdmitted(
        undefined,
        admission.kind === 'acquire' ? admission.reason : 'permission'
      )
    }
    admittedFences.push(input.fence)
    return {
      state: 'accepted' as const,
      providerIdentity: { provider: 'claude', sessionId: THREAD, uuid: input.clientMessageId }
    }
  })

  const sent = chat.rig.send('Switch right before enqueue')
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(() => expect(admittedFences).toHaveLength(1))

  expect(chat.rig.starts.mock.calls.length).toBe(starts + 1)
  expect(chat.child()).not.toBe(oldChild)
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(admittedFences[0]).toBe(chat.child()!.fence)
  expect(admittedFences[0]).not.toBe(oldChild.fence)
  expect(chat.rig.dispatch.mock.calls.slice(dispatchesBefore)).toHaveLength(2)
})

it('does not evict an agent that owes work when an account switch lands during pre-dispatch wait', async () => {
  const chat = await idleClaudeChat()
  chat.childWork([settledTask()])
  const runningChild = chat.child()!
  const starts = chat.rig.starts.mock.calls.length
  const dispatchesBefore = chat.rig.dispatch.mock.calls.length

  const captureEntered = Promise.withResolvers<void>()
  const releaseCapture = Promise.withResolvers<void>()
  let holdOnce = true
  chat.rig.host.deps.resolveWorkspacePath = async () => {
    if (holdOnce) {
      holdOnce = false
      captureEntered.resolve()
      await releaseCapture.promise
    }
    return ''
  }

  const sent = chat.rig.send('Follow-up while child owes wake-up')
  await captureEntered.promise
  chat.select('/homes/b')
  const move = chat.moveChats()
  releaseCapture.resolve()

  expect(await sent.result).toMatchObject({ ok: true })
  await move
  await eventually(() =>
    expect(chat.rig.dispatch.mock.calls.slice(dispatchesBefore)).toHaveLength(1)
  )

  const [delivered] = chat.rig.dispatch.mock.calls.slice(dispatchesBefore)
  expect(chat.rig.starts.mock.calls.length).toBe(starts)
  expect(chat.child()).toBe(runningChild)
  expect(delivered![0].fence).toBe(runningChild.fence)
})

function liveChildEvidence(id: string, kind: 'agent' | 'command'): AgentChildWorkEvidence {
  return {
    type: 'live',
    observedAt: NOW,
    child: {
      handle: { idKind: 'task_id', id },
      kind,
      residency: 'background',
      state: 'working',
      stoppable: true
    }
  }
}

function endedChildEvidence(id: string): AgentChildWorkEvidence {
  return {
    type: 'ended',
    observedAt: NOW + 10_000,
    handle: { idKind: 'task_id', id },
    outcome: 'succeeded'
  }
}

it('holds automatic continuation for a live background command on a usage-limited chat, then moves once only stalled subagents remain', async () => {
  const { chat, advance, hostSends } = await limitedChatMovingToB()
  const { host } = chat.rig
  const conversation = chat.conversation()
  host.publishChildWorkEvidence(SESSION, [
    liveChildEvidence('sub-1', 'agent'),
    liveChildEvidence('cmd-1', 'command')
  ])
  advance(20_000)

  await host.usageLimitContinue.tick()
  const held = await host.readUsageLimitContinue(SESSION)
  expect(held).toMatchObject({ resetsAt: NOW + 60_001, state: 'scheduled' })
  expect(held?.continueAt).toBeUndefined()
  expect(await hostSends()).toEqual([])
  expect(chat.child()?.accountHome).toEqual(home('/homes/a'))

  // Background command finishes while the in-process subagent stays stalled on the exhausted account.
  host.publishChildWorkEvidence(SESSION, [endedChildEvidence('cmd-1')])
  await host.usageLimitContinue.tick()
  expect((await host.readUsageLimitContinue(SESSION))?.continueAt).toBe(NOW + 20_000)

  advance(15_000)
  await host.usageLimitContinue.tick()
  await eventually(() => expect(chat.child()?.accountHome).toEqual(home('/homes/b')))
  expect(chat.conversation()).toEqual(conversation)
})

it('moves a usage-limited chat to the switched account on explicit user send even with open subagents and background commands', async () => {
  const chat = await idleClaudeChat()
  const { host } = chat.rig
  const conversation = chat.conversation()
  await chat.hitUsageLimit()
  host.publishChildWorkEvidence(SESSION, [
    liveChildEvidence('sub-1', 'agent'),
    liveChildEvidence('cmd-1', 'command')
  ])
  chat.select('/homes/b')

  // Background switch alone leaves the running background command untouched.
  await chat.moveChats()
  expect(chat.child()?.accountHome).toEqual(home('/homes/a'))

  // An explicit user send replaces the spent child on the newly selected account.
  const starts = chat.rig.starts.mock.calls.length
  await chat.sendAfterStop()
  expect(chat.rig.starts.mock.calls.length).toBe(starts + 1)
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(chat.conversation()).toEqual(conversation)
})
