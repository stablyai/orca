import { tmpdir } from 'node:os'
import {
  createRenewalRig,
  HOUR
} from '../../../../providers/accounts/automatic-switch-renewal.test-fixture'
import * as routes from '../../../../runtime/agent-session/launch/structured-agent-account-route'
import * as telemetry from '../../../../telemetry/client'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { usageLimitAutoContinueSwitchDeps } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import { switchTargetHold } from '../../../../runtime/agent-session/installation/switch-target-hold'
import { afterEach, assert, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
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
import { HostAccountLaunchEnvState } from '../../../../runtime/agent-session/environment/host-account-launch-env-state'
import { createClaudeStructuredLaunchResolver } from '../../../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { StructuredAgentAccountHomes } from '../../../../runtime/session-tabs/chat/structured-session-account-home'
import { partialRuntimeStore } from '../../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { StructuredAgentSessionInputNotAdmitted } from '../../delivery/structured-agent-session-input-admission'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.useRealTimers()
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
async function idleClaudeChat(
  autoContinueClock?: () => number,
  hasOpenDispatch?: () => boolean,
  automatic?: { settings: ReturnType<typeof getDefaultSettings>; model: string; unknown?: boolean }
) {
  await rig?.dispose()
  let selected = '/homes/a'
  let held: { gate: Promise<void>; reached: () => void } | null = null
  let childWork: AgentChildWorkView[] = []
  const hold = switchTargetHold(
    'claude',
    () => automatic?.settings ?? {},
    () => null
  )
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
    ...(automatic && {
      attach: { options: { model: automatic.model } },
      wrapAdapter: (adapter) => ({
        ...adapter,
        acquire: async (input) => ({
          ...(await adapter.acquire(input)),
          launchAccount: automatic.unknown
            ? { kind: 'fresh' as const, route: 'unknown' as const, accountHome: home(selected) }
            : {
                kind: 'fresh' as const,
                route: 'managed' as const,
                accountId: selected.slice(-1),
                accountHome: home(selected)
              }
        })
      }),
      usageLimitAutoContinue: {
        ...usageLimitAutoContinueSwitchDeps(
          () => automatic.settings,
          () => null
        ),
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        automaticSwitchAdapters: new Map([
          [
            'claude',
            {
              provider: 'claude',
              label: 'Claude',
              after: () => 0,
              idle: () => true,
              stateKey: () => '',
              switch: async () => undefined,
              targetHold: hold,
              liveAccount: hold.liveAccount
            }
          ]
        ])
      }
    }),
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
    sendOnCurrentFence: async (model?: string, queued = false) => {
      const pending = queued ? await current.workingSend() : undefined
      const fence = current.store.getConversation(SESSION)!.currentFence
      const { id, result } = current.send('and then?', pending ? 'queue-if-active' : undefined, {
        fence,
        ...(model && { carried: { model } })
      })
      const sent = await result
      expect(sent).toMatchObject({ ok: true })
      if (pending) {
        expect(sent).toMatchObject({ value: { queued: expect.anything() } })
        await current.settleAccepted(pending, 'second')
      }
      await eventually(async () => {
        const actual = pending ? current.dispatch.mock.calls.at(2)?.[0].clientMessageId : id
        expect(actual && (await current.submission(actual))?.handedOverAt).toBeDefined()
      })
    }
  }
}

function trackedSwitch() {
  const events: string[] = []
  vi.spyOn(telemetry, 'track').mockImplementation((event, props) => {
    if (event === 'automatic_account_switch_attempt' && props && 'idle_replaced' in props) {
      events.push(String(props.idle_replaced))
    }
    return true
  })
  const settings = getDefaultSettings('/homes')
  settings.automaticAccountSwitching = true
  settings.claudeManagedAccounts = ['a', 'b'].map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: NOW,
    lastAuthenticatedAt: NOW,
    updatedAt: NOW
  }))
  return { settings, events }
}
const accountChanges = [
  'removed',
  'signed out',
  'Fable',
  'all',
  'hand pick',
  'other model',
  'pick Fable',
  'queue Fable',
  'pick Opus',
  'unknown',
  'retry',
  'limited',
  'limited after reset',
  'reauth'
]
it.each(accountChanges)(
  'rechecks the kept login before the next send after an automatic switch: %s',
  async (change) => {
    const { settings, events } = trackedSwitch()
    const chat = await idleClaudeChat(undefined, undefined, {
      settings,
      unknown: change === 'unknown' || change === 'retry',
      model: change === 'Fable' || change === 'pick Opus' ? 'claude-fable-5' : 'claude-opus-4-8'
    })
    const original = chat.child()
    const thread = chat.conversation()
    chat.select('/homes/b')
    settings.activeClaudeManagedAccountIdsByRuntime = {
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    }
    if (change === 'reauth') {
      chat.rig.host.deps.adapter.launchAuthRetired = () => chat.child() === original
    }
    if (change === 'retry') {
      chat.rig.closeSession.mockResolvedValueOnce(false)
      await chat.moveChats()
      expect(events).toEqual([])
      expect(chat.child()?.close?.cause).toBe('evict')
      await chat.moveChats()
      expect(chat.child()).toBeNull()
      expect(events).toEqual(['unknown'])
      return
    }
    await chat.moveChats()
    if (change === 'unknown' || change === 'reauth') {
      expect(chat.child()).toBeNull()
      expect(events).toEqual(change === 'unknown' ? ['unknown'] : [])
      return
    }
    expect(chat.child() === original).toBe(true)
    if (change === 'limited' || change === 'limited after reset') {
      settings.accountCooldowns = { claude: { a: change === 'limited' ? NOW + 60_000 : NOW - 1 } }
      await chat.hitUsageLimit()
      await chat.sendOnCurrentFence()
      expect(events).toEqual(['spent'])
      return
    }
    if (change === 'removed') {
      settings.claudeManagedAccounts = settings.claudeManagedAccounts.slice(1)
    } else if (change === 'signed out') {
      settings.claudeManagedAccounts = settings.claudeManagedAccounts.map((a) =>
        a.id === 'a' ? { ...a, signedOutAt: NOW + 1 } : a
      )
    } else if (change === 'hand pick') {
      settings.activeClaudeManagedAccountIdsByRuntime.hostPick = { id: 'b', by: 'person' }
    } else {
      settings.accountCooldowns = {
        claude: { [change === 'all' ? 'v1:m:a:all' : 'v1:m:a:c.fableWeekly']: NOW + 60000 }
      }
    }
    const model =
      change === 'pick Opus'
        ? 'claude-opus-4-8'
        : change.endsWith(' Fable')
          ? 'claude-fable-5'
          : undefined
    await chat.sendOnCurrentFence(model, change === 'queue Fable')
    expect(chat.child()?.accountHome).toEqual(
      home(change === 'other model' || change === 'pick Opus' ? '/homes/a' : '/homes/b')
    )
    expect(chat.conversation()).toEqual(thread)
    if (model) {
      expect(events).toEqual(change === 'pick Opus' ? [] : ['spent'])
    }
  }
)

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

/** A restarted WSL host that saved account A, and an existing Claude chat's start on it. */
function restartedWslHost() {
  vi.stubEnv('ORCA_WSL_ORCAD_HOST', '1')
  vi.stubEnv('WSL_DISTRO_NAME', 'Ubuntu')
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const account = (path: string) => ({
    wslDistro: 'Ubuntu',
    claude: { ORCA_CLAUDE_PROFILE_POINTER: '~/pointer', CLAUDE_CONFIG_DIR: path },
    terminal: {}
  })
  const accounts = new HostAccountLaunchEnvState(() => false)
  accounts.restoreHostLaunchEnv(account('/homes/a'), () => {}, { expectDesktopPush: true })
  const record = { ...agentSessionRecordFixture(), launchDirectory: tmpdir() }
  const chatAtAccount = Promise.withResolvers<void>()
  const resolveLaunch = createClaudeStructuredLaunchResolver({
    store: { getRecord: () => record, pinLaunchDirectory: async () => record },
    awaitHostAccount: () => {
      const wait = accounts.prepareHostAgentLaunch(null)
      if (vi.getTimerCount() > 0) {
        chatAtAccount.resolve()
      }
      return wait
    },
    resolveEnv: () => {
      chatAtAccount.resolve()
      return { ...accounts.hostLaunchEnvFor('claude') }
    },
    resolveInheritedEnv: async () => ({ PATH: '/usr/bin', HOME: '/home/user' }),
    resolveLaunchArgs: () => [],
    resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
    resolveAuthPolicy: () => ({ account: 'system' }),
    hasTranscript: async () => true
  })
  const { sessionId, location, providerHandleChain } = record
  return {
    /** The chat's start is waiting for its account, or has already read it. */
    chatAtAccount: chatAtAccount.promise,
    push: (path: string) => accounts.setHostLaunchEnv(account(path)),
    plannedStart: async () => {
      await accounts.prepareHostAgentLaunch('claude')
      return accounts.hostLaunchEnvFor('claude').CLAUDE_CONFIG_DIR
    },
    chatStart: async () =>
      (
        await resolveLaunch({
          identity: {
            sessionId,
            workspaceId: location.workspaceId,
            hostId: 'local',
            agent: 'claude',
            providerHandle: providerHandleChain[0]!.handle
          }
        })
      ).claudeConfigDir
  }
}

// Race: the message that wakes a stopped host starts its chat before the desktop delivers a switch.
it('starts on the account delivered just after a WSL host restarts, not the saved one', async () => {
  const host = restartedWslHost()
  const starts = Promise.all([host.plannedStart(), host.chatStart()])
  await host.chatAtAccount
  host.push('/homes/b')
  expect(await starts).toEqual(['/homes/b', '/homes/b'])
})

it('waits once for an account that never arrives, then keeps the saved one', async () => {
  const host = restartedWslHost()
  const settled = vi.fn()
  const first = host.chatStart().finally(settled)
  await host.chatAtAccount
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(4_999)
  expect(settled).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(await first).toBe('/homes/a')
  // The clock no longer moves, so a second wait would hang here.
  expect(await Promise.all([host.plannedStart(), host.chatStart()])).toEqual([
    '/homes/a',
    '/homes/a'
  ])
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
  // Targeted Claude starts need a real profile router; this covers the untargeted route.
  vi.spyOn(routes, 'manualAccountMovesEnabled').mockReturnValue(false)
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
  const { settings, events } = trackedSwitch()
  const chat = await idleClaudeChat(undefined, undefined, { settings, model: 'claude-opus-4-8' })
  const oldChild = chat.child()!
  const starts = chat.rig.starts.mock.calls.length
  const dispatchesBefore = chat.rig.dispatch.mock.calls.length
  const admittedFences: number[] = []
  let switchedBeforeAdmission = false

  chat.rig.dispatch.mockImplementation(async (input) => {
    if (!switchedBeforeAdmission) {
      switchedBeforeAdmission = true
      settings.accountCooldowns = { claude: { a: NOW + 60_000 } }
      settings.activeClaudeManagedAccountIdsByRuntime = {
        host: 'b',
        wsl: {},
        hostPick: { id: 'b', by: 'automatic' }
      }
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
  expect(events).toEqual(['spent'])
  expect(chat.rig.dispatch.mock.calls.slice(dispatchesBefore)).toHaveLength(2)
})

it.each([
  ['helper working', ['child_work_active'], null],
  ['pick after helper wait', ['child_work_active', 'person_or_newer_work'], null],
  ['failed follow with helper', ['switch_failed'], null],
  ['newer pick', ['person_or_newer_work'], null],
  ['five continues', ['chain_limit'], { chain: 5 }],
  ['unknown launch', ['source_unknown'], { fence: 99, launchAccount: undefined }],
  ['missing fence', ['not_eligible'], { fence: undefined }],
  ['closed', [], null],
  ['answered', [], null]
] as const)(
  'reports the switch decision once across sweeps: %s',
  async (state, expected, patch) => {
    const t = await createRenewalRig('codex', ['a', 'b'], 'b', {})
    onTestFinished(t.dispose)
    const track = vi.spyOn(telemetry, 'track').mockReturnValue(true)
    t.setClock(NOW + 3000)
    await t.stop(SESSION, NOW + HOUR, NOW + 2000)
    if (patch) {
      const { clientDelivery } = t.host.collaboratorsForTests()
      const cut = await clientDelivery.readUsageLimitCut(SESSION, true)
      assert(cut)
      vi.spyOn(clientDelivery, 'readUsageLimitCut').mockResolvedValue({ ...cut, ...patch })
    } else if (
      state === 'helper working' ||
      state === 'pick after helper wait' ||
      state === 'failed follow with helper'
    ) {
      t.setOpenWork(() => true)
      if (state === 'failed follow with helper') {
        vi.spyOn(t.adapter, 'switch').mockRejectedValue(new Error('follow failed'))
      }
    } else if (state === 'newer pick') {
      t.updateSettings({ automaticAccountSwitchFloors: { codex: NOW + 2500 } })
    } else if (state === 'closed') {
      await t.host.tabs.setSessionTabVisibility(SESSION, false)
    } else {
      const { journal } = await t.host.conversation(SESSION)
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'reply' },
        {
          kind: 'turn',
          turnId: 'reply',
          state: 'completed',
          outcome: 'success',
          completedAt: NOW + 2500
        },
        { fence: t.record().lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    t.enable()
    await t.sweep()
    if (state === 'pick after helper wait') {
      t.updateSettings({ automaticAccountSwitchFloors: { codex: NOW + 2500 } })
      await t.sweep()
    }
    await t.sweep()
    const attempts = track.mock.calls.filter(
      ([event]) => event === 'automatic_account_switch_attempt'
    )
    if (state === 'failed follow with helper') {
      expect(attempts[0]?.[1]).toMatchObject({ outcome: 'failed', failure_class: 'threw' })
    }
    expect(attempts.map(([, props]) => props && 'reason' in props && props.reason)).toEqual(
      expected
    )
  }
)
