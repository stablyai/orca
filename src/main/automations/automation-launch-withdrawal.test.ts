// A run whose launch step timed out has already failed and let the next run go. Whatever its launch
// path was still waiting on must not start an agent, send the prompt, or post once it wakes.
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { createBotAutomationDispatcher } from './bot-automation-launch'
import { botAutomationSessions } from '../bots/bot-automation-sessions'
import { botChatSessions, type BotChatHost } from '../bots/bot-chat-session'
import { sendBotGroupAutomationRun } from '../bots/bot-group-automation-run'
import type { BotGroupRuntime } from '../bots/bot-group-runtime'
import type { BotTurnEnd } from '../bots/bot-run-turn-watch'
import { makeTestBot } from '../bots/bot.test-fixture'
import { launchAutomationTerminalAgent } from './launch/automation-terminal-launch'
import { launchAutomationChatAgent } from './launch/automation-chat-agent-launch'
import { createRuntimeAutomationService } from './runtime-automation-service'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import { TERMINAL_AGENT_START_LIMIT_MS } from './dispatch/automation-launch-steps'
import type { AutomationCreateInput } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import type { RuntimeLocalWorktreeTerminalPorts } from '../runtime/workspaces/startup/runtime-local-worktree-terminal-startup'
import { agentLaunchSurfaceFactory } from '../runtime/rpc/methods/agent-launch/agent-launch-surfaces'
import { OrcaRuntimeWithGroupFolderSetup } from '../runtime/workspaces/creation/runtime-group-folder-setup-host'
import { StructuredAgentSessionDeliveryLoop } from '../native-chat/agent-session-wire/delivery/structured-agent-session-delivery-loop'
import { StructuredAgentSessionQueuedMessageDrain } from '../native-chat/agent-session-wire/delivery/structured-agent-session-queued-messages'
import { OrchestrationMailboxNotificationCoordinator } from '../runtime/orchestration/mailbox/notifications/mailbox-notification-coordinator'
import { deliverStartupFollowupPrompt } from '../runtime/workspaces/startup/runtime-worktree-startup-readiness'
import { refusedOpeningMessage } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-opening-withdrawal'
import { resolveWorktreeAddTimeoutMs } from '../git/worktrees/worktree-operation-options'
import { createStructuredAgentSessionForWorktree } from '../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create'
import { OrcaRuntimeWithTerminalCreateDeduplication } from '../runtime/terminal/launch/terminal-create-deduplication'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

// A group-room run reserves its turns before posting; the room here has none to reserve.
vi.mock('../bots/bot-group-turn-reservation', () => ({
  reserveGroupTurns: async () => ({ turns: [], contexts: [] })
}))
// The restart test runs the runtime wiring with its runtime-only parts stubbed.
const restart = vi.hoisted(() => {
  const alerts: string[] = []
  return { alerts }
})
vi.mock('../bots/bot-run-results', async (actual) => ({
  ...(await actual<object>()),
  runtimeBotRunsNotLaunched: () => (automation: { name: string }) =>
    restart.alerts.push(automation.name)
}))
vi.mock('./bot-automation-service-wiring', () => ({
  bindBotAutomations: () => {},
  botAutomationServiceOptions: () => ({})
}))
vi.mock('./observation/self-sent-run-restart-recovery', () => ({
  selfSentRunReceipt: async () => null
}))
vi.mock('./terminal-retention/runtime-run-terminal-retention', () => ({
  createRuntimeRunTerminalRetention: () => ({ sweep: async () => {}, drain: async () => {} })
}))
vi.mock('./observation/runtime-terminal-run-observer', () => ({
  AGENT_HOOKS_REVIEW_BLOCKED_ERROR: 'hooks-review-blocked',
  createRuntimeAutomationRunTerminalObserver: () => ({
    resolveRunTerminal: () => null,
    observeCompletion: () => new Promise(() => {})
  })
}))

const bot = makeTestBot({ folderWorkspaceId: 'f1', chatSessionId: 'home-chat' })
const AGENT_HOME: FolderWorkspace = {
  id: 'f1',
  projectGroupId: 'g1',
  name: 'Reviewer',
  folderPath: '/agent-home',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1
}
const TURN_ENDED: BotTurnEnd = { outcome: 'success', message: 'Done' }

async function storeWith(input: Partial<AutomationCreateInput> = {}) {
  const store = await createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  const automation = store.createAutomation({
    name: 'Every half hour',
    prompt: 'Check',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    rrule: '*/30 * * * *',
    dtstart: new Date('2026-11-01T00:00:00Z').getTime(),
    ...input
  })
  vi.spyOn(store, 'getBots').mockReturnValue([bot])
  vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([AGENT_HOME])
  return { store, automation }
}

/** Something a launch path awaits, released by the test after the run already failed. */
function hold<T>(value: T) {
  let release!: () => void
  const held = new Promise<T>((resolve) => (release = () => resolve(value)))
  return { held, release: () => release() }
}

/** Runs one manual run past `limitMs`, then lets the stuck wait finish. */
async function failThenWake(
  service: AutomationService,
  store: Store,
  automationId: string,
  limitMs: number,
  wake: () => void
): Promise<AutomationRun | undefined> {
  const run = await service.runNow(automationId)
  const current = () => store.listAutomationRuns(automationId).find((entry) => entry.id === run.id)
  // The dispatch module loads lazily, outside fake time.
  await vi.waitFor(() => expect(current()?.status).toBe('dispatching'))
  await vi.advanceTimersByTimeAsync(limitMs + 1_000)
  const failed = current()
  wake()
  await vi.advanceTimersByTimeAsync(5_000)
  return failed
}

function agentIdentityDispatcher(
  chats: ReturnType<typeof botChatSessions>,
  groups?: BotGroupRuntime,
  nameSession: () => Promise<void> = async () => {}
) {
  const sessions = {
    ...botAutomationSessions({
      chats,
      chatTakingMail: async () => null,
      startSession: async () => 'unused',
      nameSession,
      sendToGroupRoom: (owner, sessionId, text, run) => {
        if (!groups) {
          throw new Error('no group rooms here')
        }
        return sendBotGroupAutomationRun(groups, owner, sessionId, text, run)
      }
    }),
    release: async () => {}
  }
  const results = {
    watch: async () => ({ next: async () => TURN_ENDED, dispose: () => {} }),
    deliver: vi.fn(async () => ({ status: 'completed' as const })),
    couldNotStart: vi.fn()
  }
  return { dispatcher: createBotAutomationDispatcher(sessions, results), results }
}

describe('a launch step that timed out is withdrawn', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-withdrawal-test-'))
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'performance']
    })
    vi.setSystemTime(new Date('2026-11-30T09:31:00Z'))
    restart.alerts.length = 0
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it("never sends into the agent's Chat once a send queued in its host runs late", async () => {
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' }
    })
    const queued = hold(undefined)
    const sent: string[] = []
    const host = {
      deps: {
        store: {
          getConversation: () => ({ provider: bot.agent, sessionId: 'home-chat' }),
          requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
        }
      },
      // Another mutation of this session runs first; the run's send waits behind it.
      send: async (_caller: unknown, params: { beforeRun?: () => void | Promise<void> }) => {
        await queued.held
        await params.beforeRun?.()
        sent.push('prompt')
        return { ok: true, result: { status: 'sent', clientMessageId: 'm1' } }
      },
      waitForSendSettlement: async () => ({ status: 'sent' })
    }
    const chats = botChatSessions({
      bots: { list: () => [bot], setChatSession: async () => bot },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Chat send reads only getConversation, requireWritableRecord, send and waitForSendSettlement
      host: async () => host as unknown as BotChatHost,
      createChat: async () => {},
      showTab: async () => {},
      closeChat: async () => ({ stopped: true }),
      dropUnreadMail: async () => {}
    })
    const { dispatcher, results } = agentIdentityDispatcher(chats)
    const service = new AutomationService(store, { botDispatcher: dispatcher })

    const failed = await failThenWake(
      service,
      store,
      automation.id,
      STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      queued.release
    )

    expect(failed).toMatchObject({ status: 'dispatch_failed', errorCode: 'chatDidNotTakeRun' })
    expect(sent).toEqual([])
    expect(results.deliver).not.toHaveBeenCalled()
    service.stop()
  })

  it('never posts into a group room whose queue frees up late', async () => {
    const room = 'bot-group-member-1'
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'chat', chat: { sessionId: room }, resultsTo: 'chat' }
    })
    const busy = hold(undefined)
    const appended: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a group-room run reads only queues, runtime.bots and store before its post
    const groups = {
      queues: new Map([['room-1', busy.held]]),
      runtime: { bots: { list: () => [bot] } },
      store: {
        memberOf: () => ({ member: { botId: bot.id }, group: { id: 'room-1' }, threadId: null }),
        append: () => appended.push('post')
      }
    } as unknown as BotGroupRuntime
    const { dispatcher } = agentIdentityDispatcher(
      botChatSessions({
        bots: { list: () => [bot], setChatSession: async () => bot },
        host: () => new Promise(() => {}),
        createChat: async () => {},
        showTab: async () => {},
        closeChat: async () => ({ stopped: true }),
        dropUnreadMail: async () => {}
      }),
      groups
    )
    const service = new AutomationService(store, { botDispatcher: dispatcher })

    const failed = await failThenWake(
      service,
      store,
      automation.id,
      STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      busy.release
    )

    expect(failed).toMatchObject({ status: 'dispatch_failed', errorCode: 'chatDidNotTakeRun' })
    expect(appended).toEqual([])
    service.stop()
  })

  it('never starts a terminal agent once its workspace lookup answers late', async () => {
    const { store, automation } = await storeWith()
    const lookup = hold({ scope: {}, managedWorktree: { hostId: 'local', displayName: 'wt1' } })
    const launchAgentTerminal = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an existing-workspace launch reads only these before its agent starts
    const runtime = {
      resolveManagedTerminalWorkspaceTarget: () => lookup.held,
      launchAgentTerminal
    } as unknown as OrcaRuntimeService
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: (request) => launchAutomationTerminalAgent(runtime, { ...request, runs: [] }),
        available: () => true
      }
    })

    const failed = await failThenWake(
      service,
      store,
      automation.id,
      TERMINAL_AGENT_START_LIMIT_MS,
      lookup.release
    )

    expect(failed).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'terminalDidNotStart',
      errorParams: { seconds: '90' }
    })
    expect(launchAgentTerminal).not.toHaveBeenCalled()
    service.stop()
  })

  it('never sends into a reused chat once its record store opens late', async () => {
    const { store, automation } = await storeWith({
      launchSetupPatch: { surface: 'chat' },
      reuseSession: true
    })
    const previous: AutomationRun = {
      ...store.createAutomationRun(automation, Date.parse('2026-11-30T09:00:00Z'), 'scheduled'),
      sessionKind: 'chat',
      chatSessionId: 'chat-1'
    }
    const opened = hold({
      readOnly: false,
      selectWritableRecord: () => ({ kind: 'writable' }),
      isSessionUnreadable: () => false,
      getConversation: () => ({
        provider: 'claude',
        location: { workspaceId: 'r1::wt1' },
        currentFence: 1
      })
    })
    const send = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse calls only send on the host
    setStructuredAgentSessionHost({ send } as unknown as Parameters<
      typeof setStructuredAgentSessionHost
    >[0])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse reads only these before its send
    const runtime = {
      openAgentSessionRecordStore: () => opened.held,
      ensureStructuredAgentSessionHost: async () => {}
    } as unknown as OrcaRuntimeService
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'unused' }),
        available: () => true
      },
      chatDispatcher: (request) =>
        launchAutomationChatAgent(runtime, { ...request, runs: [previous] })
    })

    const failed = await failThenWake(
      service,
      store,
      automation.id,
      STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      opened.release
    )

    expect(failed).toMatchObject({ status: 'dispatch_failed', errorCode: 'chatDidNotTakeRun' })
    expect(send).not.toHaveBeenCalled()
    setStructuredAgentSessionHost(null)
    service.stop()
  })

  it('does not count a sleep against a launch step', async () => {
    const { store, automation } = await storeWith()
    const launch = vi.fn(() => new Promise<never>(() => {}))
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true }
    })
    const run = await service.runNow(automation.id)
    const status = () =>
      store.listAutomationRuns(automation.id).find((r) => r.id === run.id)?.status
    await vi.waitFor(() => expect(launch).toHaveBeenCalled())

    await vi.advanceTimersByTimeAsync(60_000)
    // The laptop sleeps for an hour: the wall clock jumps, the process does not run.
    vi.setSystemTime(Date.now() + 60 * 60_000)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(status()).toBe('dispatching')
    await vi.advanceTimersByTimeAsync(TERMINAL_AGENT_START_LIMIT_MS - 80_000 + 1_000)
    expect(status()).toBe('dispatch_failed')
    service.stop()
  })

  it("alerts the owner when an agent identity's run was left starting at restart", async () => {
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
    })
    const run = store.createAutomationRun(automation, Date.parse('2026-11-30T09:30:00Z'), 'manual')
    // Saved by an older build, before an agent identity's rows were marked as chat runs.
    store.updateAutomationRun({ runId: run.id, status: 'dispatching', sessionKind: 'terminal' })
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a restart's settlement reads only these
    const runtime = {
      openedAgentSessionRecordStore: () => null,
      openAgentSessionRecordStore: async () => ({ getOperationRow: () => null }),
      canOpenRunTerminals: () => true,
      setAutomationService: () => {},
      notifyAutomationsChanged: () => {}
    } as unknown as OrcaRuntimeService

    const service = createRuntimeAutomationService({
      store,
      runtime,
      allowRemoteHostScheduling: false
    })
    service.start()

    await vi.waitFor(() =>
      expect(store.listAutomationRuns(automation.id)[0]?.status).toBe('dispatch_failed')
    )
    expect(restart.alerts).toEqual([automation.name])
    service.stop()
  })

  it("hands a launch's abort to a terminal agent's start", async () => {
    const { store, automation } = await storeWith()
    const signals: (AbortSignal | undefined)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an existing-workspace launch reads only these before its agent starts
    const runtime = {
      resolveManagedTerminalWorkspaceTarget: async () => ({
        scope: {},
        managedWorktree: { hostId: 'local', displayName: 'wt1' }
      }),
      launchAgentTerminal: (_worktree: string, opts: { signal?: AbortSignal }) => {
        signals.push(opts.signal)
        return new Promise(() => {})
      }
    } as unknown as OrcaRuntimeService
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: (request) => launchAutomationTerminalAgent(runtime, { ...request, runs: [] }),
        available: () => true
      }
    })

    await failThenWake(service, store, automation.id, TERMINAL_AGENT_START_LIMIT_MS, () => {})

    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(true)
    service.stop()
  })

  it("passes a terminal agent start's abort on to its terminal", async () => {
    const signal = new AbortController().signal
    const createTerminal = vi.fn(async () => ({ handle: 'h1' }))
    const runtime = { store: { getRepos: () => [] }, createTerminal }

    await OrcaRuntimeWithTerminalCreateDeduplication.prototype.launchAgentTerminal.call(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launchAgentTerminal reads only store and createTerminal here
      runtime as unknown as OrcaRuntimeWithTerminalCreateDeduplication,
      'id:wt1',
      { agent: 'claude', prompt: '', signal },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only the ids and host of the resolved target
      {
        worktree: { id: 'r1::wt1', repoId: 'r1' },
        repo: { id: 'r1', path: '/repo' }
      } as unknown as Parameters<
        OrcaRuntimeWithTerminalCreateDeduplication['launchAgentTerminal']
      >[2]
    )

    expect(createTerminal).toHaveBeenCalledWith(
      'id:r1::wt1',
      expect.objectContaining({ signal }),
      undefined,
      expect.anything(),
      undefined
    )
  })

  it("withdraws a new chat's opening message when its launch aborts while the chat is founded", async () => {
    const launch = new AbortController()
    let delivered: boolean | undefined
    const host = {
      deps: { store: { getOperationRow: () => null }, agents: {} },
      create: async (
        _caller: unknown,
        _attach: unknown,
        opts: { beforeDelivery?: () => boolean }
      ) => {
        // The run's step runs out while the chat's journal is still opening.
        await Promise.resolve().then(() => launch.abort())
        delivered = opts.beforeDelivery?.() !== false
        return { ok: true, value: { sessionId: 's1' } }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an at-rest create reads only the resolved intent here
    const runtime = {
      resolveStructuredAgentSessionCreateIntent: async () => ({
        provider: 'claude',
        agent: 'claude',
        options: {},
        location: { workspaceId: 'r1::wt1' }
      })
    } as unknown as OrcaRuntimeService

    type Founder = Awaited<
      ReturnType<Parameters<typeof createStructuredAgentSessionForWorktree>[0]['ensureHost']>
    >
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an at-rest create calls only deps and create on the host
    const founder = host as unknown as Founder
    const created = createStructuredAgentSessionForWorktree({
      runtime,
      ensureHost: async () => founder,
      caller: { callerKey: 'automation' },
      envelope: {
        sessionId: 's1',
        clientOperationId: 'op-1',
        expectedRuntimeFence: 0,
        payloadFingerprint: 'fp'
      },
      worktree: 'id:r1::wt1',
      agent: 'claude',
      activate: false,
      atRest: true,
      publishTab: false,
      firstMessage: { clientMessageId: 'm1', body: { kind: 'message', role: 'user', blocks: [] } },
      signal: launch.signal
    })
    await created

    expect(delivered).toBe(false)
  })

  it("never starts a new workspace's agent, its setup tabs or its prompt once the workspace finishes late", async () => {
    const { store, automation } = await storeWith({ workspaceMode: 'new_per_run' })
    const created = hold(undefined)
    const createSignals: (AbortSignal | undefined)[] = []
    const terminalSignals: (AbortSignal | undefined)[] = []
    const provisionSignals: (AbortSignal | undefined)[] = []
    const readinessReads = vi.fn(() => 'pty-1')
    // The workspace's own terminal startup, through the ports a real create uses.
    const portsHost = {
      ptyController: { spawn: () => {} },
      shouldProvisionWorktreeInBackground: () => false,
      createTerminal: async (_selector: string, options: { signal?: AbortSignal }) => {
        terminalSignals.push(options.signal)
        return { handle: 'terminal-1' }
      },
      deliverStartupFollowup: (
        handle: string,
        followup: { agent: 'claude'; prompt: string },
        options: { signal?: AbortSignal }
      ) =>
        deliverStartupFollowupPrompt(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an aborted delivery returns before reading the runtime
          {} as Parameters<typeof deliverStartupFollowupPrompt>[0],
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delivery reads the host's pty first; nothing else is reached
          { getPtyId: readinessReads } as unknown as Parameters<
            typeof deliverStartupFollowupPrompt
          >[1],
          handle,
          followup,
          options
        ),
      provisionManagedWorktreeTerminals: async (options: { signal?: AbortSignal }) => {
        provisionSignals.push(options.signal)
        return { setupSpawned: false, setupTerminalHandle: null }
      }
    }
    type Ports = RuntimeLocalWorktreeTerminalPorts
    type TerminalOptions = Parameters<Ports['createTerminal']>[1]
    type Followup = Parameters<Ports['sendFollowup']>[1]
    type Terminal = Parameters<Ports['sendFollowup']>[2]
    type ProvisionArgs = Parameters<Ports['provision']>[0]
    type TerminalPorts = {
      localWorktreeTerminalPorts: (
        args: { signal?: AbortSignal },
        activate: () => void
      ) => {
        // Only what each port reads here: the test checks the launch's signal reaches it.
        createTerminal: (selector: string, options: Partial<TerminalOptions>) => Promise<unknown>
        sendFollowup: (handle: string, followup: Followup, terminal: Partial<Terminal>) => void
        provision: (options: Pick<ProvisionArgs, 'worktreeSelector'>) => Promise<unknown>
      }
    }
    const setupHost = OrcaRuntimeWithGroupFolderSetup.prototype
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ports are protected; built here exactly as a create builds them
    const portsOf = (setupHost as unknown as TerminalPorts).localWorktreeTerminalPorts
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a new-workspace launch reads only createManagedWorktree here
    const runtime = {
      createManagedWorktree: async (args: { signal?: AbortSignal }) => {
        createSignals.push(args.signal)
        await created.held
        const ports = portsOf.call(portsHost, args, () => {})
        await ports.createTerminal('id:r1::wt2', {})
        ports.sendFollowup('terminal-1', { agent: 'claude', prompt: 'Check' }, {})
        await ports.provision({ worktreeSelector: 'id:r1::wt2' })
        return new Promise(() => {})
      }
    } as unknown as OrcaRuntimeService
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: (request) => launchAutomationTerminalAgent(runtime, { ...request, runs: [] }),
        available: () => true
      }
    })

    const failed = await failThenWake(
      service,
      store,
      automation.id,
      resolveWorktreeAddTimeoutMs() + TERMINAL_AGENT_START_LIMIT_MS,
      created.release
    )

    expect(failed).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'newWorkspaceDidNotStart'
    })
    // Each spawn gets the aborted signal, which terminal creation checks before it spawns.
    expect(
      [...createSignals, ...terminalSignals, ...provisionSignals].map((x) => x?.aborted)
    ).toEqual([true, true, true])
    expect(readinessReads).not.toHaveBeenCalled()
    service.stop()
  })

  it("keeps a chat's delivery, queued drain and mail working for later sends after a run that started them timed out", async () => {
    const { store, automation } = await storeWith({ launchSetupPatch: { surface: 'chat' } })
    const later = hold(undefined)
    // Whether a later chat's opening message, for someone else, would still be kept.
    const refusedLater: Record<string, boolean> = {}
    const probe = (name: string) =>
      later.held.then(() => {
        refusedLater[name] =
          refusedOpeningMessage({
            firstMessage: {
              clientMessageId: `later-${name}`,
              body: { kind: 'message', role: 'user', blocks: [] }
            }
          }) !== undefined
      })
    // Long-lived per-session work, started by the run's committed send and kept for later turns.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: run is private; the spy replaces it with a stand-in for the provider's delivery
    const loopPrototype = StructuredAgentSessionDeliveryLoop.prototype as unknown as {
      run: () => Promise<void>
    }
    vi.spyOn(loopPrototype, 'run').mockImplementation(() =>
      probe('delivery').then(() => new Promise<void>(() => {}))
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wake reads only activityChanged before run, which is replaced above
    const loopDeps = {} as unknown as ConstructorParameters<
      typeof StructuredAgentSessionDeliveryLoop
    >[0]
    const delivery = new StructuredAgentSessionDeliveryLoop(loopDeps)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: schedule reads only sessions and serialize here
    const drain = new StructuredAgentSessionQueuedMessageDrain({
      sessions: new Map([
        ['s1', { journal: { queuedMessages: { waitingCount: () => 1 }, reopenFloor: () => null } }]
      ]),
      serialize: () => probe('drain')
    } as unknown as ConstructorParameters<typeof StructuredAgentSessionQueuedMessageDrain>[0])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run mailbox's arrival reads only waiters and deliverForHandle
    const mail = new OrchestrationMailboxNotificationCoordinator({
      getMessageWaiters: () => undefined,
      deliverForHandle: () => void probe('mail')
    } as unknown as ConstructorParameters<typeof OrchestrationMailboxNotificationCoordinator>[0])
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'unused' }),
        available: () => true
      },
      // The run's prompt is committed, then the launch waits past its limit for the chat to settle.
      chatDispatcher: async () => {
        void delivery.wake('s1')
        drain.schedule('s1')
        mail.notifyMessageArrived('run:other-agent')
        return new Promise(() => {})
      }
    })

    await failThenWake(
      service,
      store,
      automation.id,
      STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      later.release
    )

    expect(refusedLater).toEqual({ delivery: false, drain: false, mail: false })
    service.stop()
  })

  it("passes a launch's abort on to the terminal a structured launch falls back to", async () => {
    const signal = new AbortController().signal
    const createTerminal = vi.fn(() => Promise.reject(new Error('stop here')))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the terminal surface reads only createTerminal before it spawns
    const context = { runtime: { createTerminal } } as unknown as Parameters<
      typeof agentLaunchSurfaceFactory
    >[0]

    await agentLaunchSurfaceFactory(context)
      .createTerminalAgent({ worktreeId: 'r1::wt1', agent: 'claude', signal })
      .catch(() => {})

    expect(createTerminal).toHaveBeenCalledWith('id:r1::wt1', expect.objectContaining({ signal }))
  })

  it('never starts a terminal agent when the automation stops while its workspace is looked up', async () => {
    const { store, automation } = await storeWith()
    const lookup = hold({ scope: {}, managedWorktree: { hostId: 'local', displayName: 'wt1' } })
    const launchAgentTerminal = vi.fn(() => new Promise(() => {}))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an existing-workspace launch reads only these before its agent starts
    const runtime = {
      resolveManagedTerminalWorkspaceTarget: () => lookup.held,
      launchAgentTerminal,
      getStructuredAgentSessionCreateSupport: () => ({ supported: false }),
      getSettings: () => ({})
    } as unknown as OrcaRuntimeService
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: (request) => launchAutomationTerminalAgent(runtime, { ...request, runs: [] }),
        available: () => true
      }
    })
    const run = await service.runNow(automation.id)
    await vi.waitFor(() =>
      expect(store.listAutomationRuns(automation.id).find((r) => r.id === run.id)?.status).toBe(
        'dispatching'
      )
    )

    // Stopped well inside the start limit, so no timeout withdraws the launch.
    service.stop()
    lookup.release()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(launchAgentTerminal).not.toHaveBeenCalled()
  })

  it('never fails a run whose new conversation took the prompt while its rename is slow', async () => {
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
    })
    const { dispatcher } = agentIdentityDispatcher(
      botChatSessions({
        bots: { list: () => [bot], setChatSession: async () => bot },
        host: () => new Promise(() => {}),
        createChat: async () => {},
        showTab: async () => {},
        closeChat: async () => ({ stopped: true }),
        dropUnreadMail: async () => {}
      }),
      undefined,
      () => new Promise(() => {})
    )
    const service = new AutomationService(store, { botDispatcher: dispatcher })

    const started = await service.runNow(automation.id)
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_START_WAIT_MS + 1_000)

    const run = store.listAutomationRuns(automation.id).find((entry) => entry.id === started.id)
    expect(run).toMatchObject({ status: 'completed', chatSessionId: 'unused' })
    service.stop()
  })

  it('records a reused chat that took the prompt as dispatched when opening its tab is slow', async () => {
    const { store, automation } = await storeWith({
      launchSetupPatch: { surface: 'chat' },
      reuseSession: true
    })
    const previous: AutomationRun = {
      ...store.createAutomationRun(automation, Date.parse('2026-11-30T09:00:00Z'), 'scheduled'),
      sessionKind: 'chat',
      chatSessionId: 'chat-1'
    }
    const send = vi.fn(async () => ({ ok: true }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse calls only send and revealSession on the host
    const reuseHost = {
      send,
      revealSession: () => new Promise(() => {})
    } as unknown as Parameters<typeof setStructuredAgentSessionHost>[0]
    setStructuredAgentSessionHost(reuseHost)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse reads only these before its send
    const runtime = {
      openAgentSessionRecordStore: async () => ({
        readOnly: false,
        selectWritableRecord: () => ({ kind: 'writable' }),
        isSessionUnreadable: () => false,
        getConversation: () => ({
          provider: 'claude',
          location: { workspaceId: 'r1::wt1' },
          currentFence: 1
        })
      }),
      ensureStructuredAgentSessionHost: async () => {}
    } as unknown as OrcaRuntimeService
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'unused' }),
        available: () => true
      },
      chatDispatcher: (request) =>
        launchAutomationChatAgent(runtime, { ...request, runs: [previous] })
    })

    const run = await failThenWake(
      service,
      store,
      automation.id,
      STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      () => {}
    )

    expect(send).toHaveBeenCalledTimes(1)
    expect(run).toMatchObject({ status: 'dispatched', chatSessionId: 'chat-1' })
    setStructuredAgentSessionHost(null)
    service.stop()
  })
})
