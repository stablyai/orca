import { afterEach, expect, it, vi } from 'vitest'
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
import { StructuredAgentAccountHomes } from '../../../../runtime/session-tabs/chat/structured-session-account-home'
import { partialRuntimeStore } from '../../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { StructuredAgentSessionInputNotAdmitted } from '../../delivery/structured-agent-session-input-admission'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rig?.dispose()
})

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
    /** A send on the chat's current fence, as a chat view or a bot's dispatch reads it. */
    sendOnCurrentFence: async () => {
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
  await chat.sendOnCurrentFence()
  expect(chat.rig.starts.mock.calls.length).toBe(starts + 1)
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(chat.conversation()).toEqual(conversation)
})

it("resumes an existing chat on the account a WSL host's desktop pushed, at its next send", async () => {
  const chat = await idleClaudeChat()
  const conversation = chat.conversation()
  const homes = new StructuredAgentAccountHomes({
    getAccounts: () => ({
      prepareHostAgentLaunch: async () => {},
      getClaudeConfigDirectory: () => null
    }),
    requireStore: () => partialRuntimeStore({ getSettings: () => ({}) }),
    resolveWorktreePath: async () => '/workspace',
    launchEnv: () => ({
      ORCA_CLAUDE_PROFILE_POINTER: '~/.local/share/orca/pointer',
      CLAUDE_CONFIG_DIR: '/homes/b'
    }),
    getCodexLaunchPreparer: () => null,
    getCodexLaunchHomeReader: () => null
  })
  chat.rig.host.deps.launchAccountHome = (record, purpose) =>
    homes.resolveForRecord(record, purpose)
  vi.stubEnv('ORCA_WSL_ORCAD_HOST', '1')
  vi.stubEnv('WSL_DISTRO_NAME', 'Ubuntu')
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')

  chat.select('/homes/b')
  await chat.sendOnCurrentFence()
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
