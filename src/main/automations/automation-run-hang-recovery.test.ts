import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { createRuntimeRunTerminalRetention } from './terminal-retention/runtime-run-terminal-retention'
import { RUN_TERMINAL_GRACE_MS } from './terminal-retention/run-terminal-retention'
import { installManagedPolicy } from '../../shared/orca-profiles/managed-device-policy'
import { parseRawManagedPolicy } from '../../shared/orca-profiles/orca-managed-policy'
import type { AutomationServiceOptions } from './automation-service-options'
import { TERMINAL_AGENT_START_LIMIT_MS } from './dispatch/automation-launch-steps'
import { createBotAutomationDispatcher, type BotAutomationSessions } from './bot-automation-launch'
import type { AutomationLaunch } from './launch/automation-launch'
import type { AutomationBotTarget } from '../../shared/automations/automation-definition'
import type { BotRunSend, BotTurnEnd } from '../bots/bot-run-turn-watch'
import { botRunNotLaunchedAlerts } from '../bots/bot-could-not-finish'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import { ensureStructuredAgentSessionHost } from '../runtime/agent-session/installation/structured-agent-session-runtime'
import { installOnJournal } from '../runtime/agent-session/installation/structured-agent-session-host-assembly'
import { recordStructuredAgentSessionHostInstallRefusal } from '../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { OrcaRuntimeWithGetStructuredAgentSessionCreateSupport } from '../runtime/session-tabs/chat/structured-session-create-support'
import { journalOpenRefusalError } from '../native-chat/agent-session-journal/replay/journal-open-failure'

vi.mock('electron', () => ({
  app: {
    getPath: () => testState.dir
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

// The next record-store open waits until the test lets it finish.
const recordStoreOpens = vi.hoisted(() => ({ wedgeNext: false, finish: (): void => {} }))
vi.mock('../runtime/agent-session/records/agent-session-record-store-slot', async (actual) => ({
  ...(await actual<object>()),
  openAgentSessionRecordStoreOnce: () => {
    if (!recordStoreOpens.wedgeNext) {
      return Promise.resolve({ store: {} })
    }
    recordStoreOpens.wedgeNext = false
    return new Promise((resolve) => (recordStoreOpens.finish = () => resolve({ store: {} })))
  }
}))
const catalogOwners = vi.hoisted(() => ({ created: 0 }))
vi.mock('../runtime/agent-session/model-catalog/structured-agent-model-catalog-wiring', () => ({
  ensureStructuredAgentModelCatalogOwner: async () => {
    catalogOwners.created += 1
    return {}
  },
  stopStructuredAgentModelCatalogOwner: async () => {}
}))
vi.mock('../native-chat/conversation-files/native-chat-scratch-folder-migration', () => ({
  migrateLegacyNativeChatVisualsFolders: async () => {}
}))
vi.mock('../runtime/agent-session/installation/structured-agent-session-host-assembly', () => ({
  installOnJournal: vi.fn(async () => ({ host: { installed: true } }))
}))

const HALF_HOUR = '*/30 * * * *'
const TURN_ENDED: BotTurnEnd = { outcome: 'success', message: 'Done' }
const BOT_HOME: FolderWorkspace = {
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

async function storeWithAutomation(bot?: AutomationBotTarget) {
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
    rrule: HALF_HOUR,
    dtstart: new Date('2026-11-01T00:00:00Z').getTime(),
    ...(bot ? { bot } : {})
  })
  return { store, automation }
}

const bot = makeTestBot({ folderWorkspaceId: 'f1' })

/** An automation run as an agent identity whose new conversation opens only when the test lets it; it honours withdrawal
 *  as the session host does. */
async function botAutomationService(
  opts: {
    onRunNotLaunched?: AutomationServiceOptions['onRunNotLaunched']
    turnEnds?: Promise<BotTurnEnd>
    runsIn?: 'new' | 'chat'
  } = {}
) {
  const runsIn = opts.runsIn ?? 'new'
  const { store, automation } = await storeWithAutomation({
    botId: bot.id,
    runsIn,
    resultsTo: 'chat'
  })
  vi.spyOn(store, 'getBots').mockReturnValue([bot])
  vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([BOT_HOME])
  const opens: (() => void)[] = []
  const sent: string[] = []
  const withdrawn: string[] = []
  const send: BotRunSend = { sessionId: 's1', clientMessageId: 'm1', fingerprint: 'f' }
  const sessions: BotAutomationSessions = {
    startConversation: async (_bot, input) => {
      await new Promise<void>((resolve) => opens.push(resolve))
      ;(input.beforeDelivery?.() === false ? withdrawn : sent).push(input.text)
      return send
    },
    // A Chat paused on a usage limit takes the prompt into its queue at once.
    sendToChat: async (_bot, _home, text) => {
      sent.push(text)
      return send
    },
    homeOf: () => 'owner',
    sendToBotChat: async () => send,
    sendToSession: async () => send,
    release: async () => {}
  }
  const results = {
    watch: async () => ({
      next: () => opts.turnEnds ?? Promise.resolve(TURN_ENDED),
      dispose: () => {}
    }),
    deliver: vi.fn(async () => ({ status: 'completed' as const })),
    couldNotStart: vi.fn()
  }
  const service = new AutomationService(store, {
    botDispatcher: createBotAutomationDispatcher(sessions, results),
    ...(opts.onRunNotLaunched ? { onRunNotLaunched: opts.onRunNotLaunched } : {})
  })
  return { store, automation, service, opens, sent, withdrawn, results }
}

describe('a run that never launches', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-hang-test-'))
    // The step limits count awake time, which reads the monotonic clock too.
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance']
    })
    vi.setSystemTime(new Date('2026-11-30T09:31:00Z'))
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('fails at the terminal start limit, names the step, alerts, and lets the next run launch', async () => {
    const { store, automation } = await storeWithAutomation()
    const launch = vi
      .fn<() => Promise<AutomationLaunch>>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-2' })
    const onRunNotLaunched = vi.fn()
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true },
      onRunNotLaunched
    })

    const stuck = await service.runNow(automation.id)
    // A manual run is keyed by its start time.
    vi.setSystemTime(Date.now() + 1_000)
    const next = await service.runNow(automation.id)
    const row = (id: string) => store.listAutomationRuns(automation.id).find((run) => run.id === id)
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    expect(row(next.id)?.status).toBe('pending')
    await vi.advanceTimersByTimeAsync(TERMINAL_AGENT_START_LIMIT_MS + 1_000)

    await vi.waitFor(() => expect(row(next.id)?.status).toBe('dispatched'))
    expect(row(stuck.id)).toMatchObject({
      status: 'dispatch_failed',
      error: "The agent's terminal did not start within 90 s."
    })
    expect(onRunNotLaunched).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it('withdraws a timed-out run whose chat opens late, so it never sends or posts', async () => {
    const { store, automation, service, opens, sent, withdrawn, results } =
      await botAutomationService()

    const run = await service.runNow(automation.id)
    await vi.waitFor(() => expect(opens).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_START_WAIT_MS + 1_000)
    await vi.waitFor(() =>
      expect(store.listAutomationRuns(automation.id)[0]).toMatchObject({
        id: run.id,
        status: 'dispatch_failed',
        error: "The agent's chat did not take this run within 120 s."
      })
    )

    // The overloaded host recovers after the run failed.
    opens[0]()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(withdrawn).toEqual(['Check'])
    expect(sent).toEqual([])
    expect(results.deliver).not.toHaveBeenCalled()
    expect(results.couldNotStart).not.toHaveBeenCalled()
    service.stop()
  })

  it('updates one notice per automation when its runs keep failing to start', async () => {
    const notify = vi.fn()
    const { automation, service, opens } = await botAutomationService({
      onRunNotLaunched: botRunNotLaunchedAlerts({ notify }, () => [bot])
    })

    await service.runNow(automation.id)
    await vi.waitFor(() => expect(opens).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_START_WAIT_MS + 1_000)
    vi.setSystemTime(Date.now() + 1_000)
    await service.runNow(automation.id)
    await vi.waitFor(() => expect(opens).toHaveLength(2))
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_START_WAIT_MS + 1_000)

    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2))
    const [first, second] = notify.mock.calls.map(([notice]) => notice.id)
    expect(second).toBe(first)
    service.stop()
  })

  it('never times out a run waiting on a usage limit after its prompt was queued', async () => {
    let endTurn!: (ended: BotTurnEnd) => void
    const onRunNotLaunched = vi.fn()
    const { store, automation, service, sent, results } = await botAutomationService({
      runsIn: 'chat',
      onRunNotLaunched,
      turnEnds: new Promise((resolve) => (endTurn = resolve))
    })

    const run = await service.runNow(automation.id)
    await vi.waitFor(() => expect(sent).toEqual(['Check']))
    // The limit resets hours later; only then does the queued turn run and end.
    await vi.advanceTimersByTimeAsync(5 * 60 * 60_000)
    expect(store.listAutomationRuns(automation.id)[0]).toMatchObject({
      id: run.id,
      status: 'dispatched'
    })
    endTurn(TURN_ENDED)
    await vi.waitFor(() => expect(results.deliver).toHaveBeenCalledTimes(1))
    expect(onRunNotLaunched).not.toHaveBeenCalled()
    service.stop()
  })

  it('keeps at most one scheduled run queued behind one still starting', async () => {
    vi.setSystemTime(new Date('2026-11-30T09:59:00Z'))
    const { store, automation } = await storeWithAutomation()
    // Its setup script holds delivery, which is never timed.
    const launch = vi.fn(async () => ({
      workspaceId: 'r1::wt1',
      terminalSessionId: 'tab-1',
      delivery: new Promise<{ error: string | null }>(() => {})
    }))
    const service = new AutomationService(store, {
      tickMs: 60_000,
      terminalLauncher: { launch, available: () => true }
    })

    service.start()
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000)

    const rows = store
      .listAutomationRuns(automation.id)
      .map((run) => [new Date(run.scheduledFor).toISOString().slice(11, 16), run.status])
    expect(rows).toEqual(
      expect.arrayContaining([
        ['10:00', 'dispatching'],
        ['10:30', 'pending']
      ])
    )
    const skipped = store
      .listAutomationRuns(automation.id)
      .filter((run) => run.status !== 'dispatching' && run.status !== 'pending')
    expect(skipped).toHaveLength(1)
    expect(skipped[0]).toMatchObject({
      status: 'skipped_unavailable',
      errorCode: 'earlierRunQueued'
    })
    expect(launch).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it('starts the restricted restart grace only once the terminal surface can reattach', async () => {
    const { store, automation } = await storeWithAutomation()
    const run = store.createAutomationRun(automation, Date.now() - 60_000, 'scheduled')
    store.updateAutomationRun({ runId: run.id, status: 'dispatching', sessionKind: 'terminal' })
    let available = false
    const launch = vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'new' }))
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => available },
      terminalObserver: {
        resolveRunTerminal: () => null,
        observeCompletion: () => new Promise(() => {})
      }
    })
    const status = () =>
      store.listAutomationRuns(automation.id).find((r) => r.id === run.id)?.status
    installManagedPolicy(parseRawManagedPolicy({ disableUnattendedAgents: true }, 'macos-mdm'))
    try {
      service.start()
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      expect(status()).toBe('dispatching')
      available = true
      await vi.advanceTimersByTimeAsync(2_000)
      await vi.advanceTimersByTimeAsync(120_000 - 1)
      expect(status()).toBe('dispatching')
      await vi.advanceTimersByTimeAsync(1)
      expect(status()).toBe('dispatch_failed')
      expect(launch).not.toHaveBeenCalled()
    } finally {
      service.stop()
      installManagedPolicy({ status: 'none' })
    }
  })

  it('sweeps retained terminals after a restricted restart without running the scheduler', async () => {
    const { store, automation } = await storeWithAutomation()
    const panes = ['reattached', 'used', 'live', 'keep1', 'keep2', 'keep3', 'dead']
    for (const [index, id] of panes.entries()) {
      const dispatchedAt = Date.now() - (panes.length - index) * 1_000
      const run = store.createAutomationRun(automation, dispatchedAt, 'scheduled')
      store.updateAutomationRun({
        runId: run.id,
        status: 'dispatched',
        dispatchedAt,
        terminalSessionId: id,
        terminalPaneKey: `${id}:00000000-0000-4000-8000-000000000001`,
        terminalPtyId: id
      })
      if (id !== 'reattached') {
        store.updateAutomationRun({ runId: run.id, status: 'completed' })
      }
    }
    const closed: string[] = []
    const runtime = {
      getTerminalHandleForPaneKey: (key: string) => key.split(':')[0],
      getTerminalPtyIdForHandle: (handle: string) => handle,
      getPtyLivenessVerdict: (id: string) => ({ status: id === 'dead' ? 'exited' : 'alive' }),
      getWorkspaceSessionForWorktree: () => null,
      readTerminalClientUse: (id: string) => (id === 'used' ? 'used' : 'unused'),
      getAgentStatusRowsForPane: (key: string) =>
        key.startsWith('live:') ? [{ state: 'working' }] : [],
      confirmTerminalShellAlone: async () => false,
      closeTerminal: async (handle: string) => closed.push(handle)
    }
    const launch = vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'new' }))
    const service = new AutomationService(store, {
      tickMs: RUN_TERMINAL_GRACE_MS,
      terminalLauncher: { launch, available: () => true },
      terminalObserver: {
        resolveRunTerminal: (run) => run.terminalPtyId,
        observeCompletion: async () => ({ status: 'completed' })
      },
      runTerminalRetention: (owner) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the terminal runtime surface is needed.
        createRuntimeRunTerminalRetention(owner, store, runtime as never)
    })
    service.onTick = vi.fn()
    const sweep = vi.spyOn(service.runTerminalRetention!, 'sweep')
    const tick = async () => {
      await vi.advanceTimersByTimeAsync(RUN_TERMINAL_GRACE_MS)
      await sweep.mock.results.at(-1)?.value
    }
    const retained = () =>
      store
        .listAutomationRuns()
        .map((run) => run.terminalPtyId)
        .filter(Boolean)
        .sort()
    installManagedPolicy(parseRawManagedPolicy({ disableUnattendedAgents: true }, 'macos-mdm'))
    try {
      service.start()
      service.start()
      await tick()
      expect(retained()).toEqual(['keep1', 'keep2', 'keep3', 'live', 'reattached', 'used'])
      expect(closed).toEqual([])
      service.stop()
      await tick()
      expect(sweep).toHaveBeenCalledTimes(1)
      service.start()
      service.start()
      await tick()
      expect(sweep).toHaveBeenCalledTimes(2)
      expect(closed).toEqual(['reattached'])
      expect(retained()).toEqual(['keep1', 'keep2', 'keep3', 'live', 'used'])
      expect(store.listAutomationRuns().map((run) => run.status)).toEqual(
        panes.map(() => 'completed')
      )
      expect(service.onTick).not.toHaveBeenCalled()
      expect(launch).not.toHaveBeenCalled()
    } finally {
      service.stop()
      installManagedPolicy({ status: 'none' })
    }
  })

  it('starts no restricted scheduler timer without terminal retention', async () => {
    const { store } = await storeWithAutomation()
    const service = new AutomationService(store)
    installManagedPolicy(parseRawManagedPolicy({ disableUnattendedAgents: true }, 'macos-mdm'))
    try {
      const timers = vi.getTimerCount()
      service.start()
      expect(vi.getTimerCount()).toBe(timers)
    } finally {
      service.stop()
      installManagedPolicy({ status: 'none' })
    }
  })

  it('strands all pending runs with one notice per affected automation instead of catch-up', async () => {
    const { store, automation } = await storeWithAutomation()
    const other = store.createAutomation({
      name: 'Second task',
      prompt: 'Review',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      rrule: HALF_HOUR,
      dtstart: Date.parse('2026-11-01T00:00:00Z')
    })
    store.createAutomationRun(automation, Date.now() - 60_000, 'scheduled')
    store.createAutomationRun(automation, Date.now() - 30_000, 'manual')
    store.createAutomationRun(other, Date.now() - 60_000, 'scheduled')
    const notices: string[] = []
    const launch = vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'new' }))
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true },
      terminalObserver: {
        resolveRunTerminal: () => null,
        observeCompletion: () => new Promise(() => {})
      },
      onRunNotLaunched: (entry) => notices.push(entry.id)
    })
    installManagedPolicy(parseRawManagedPolicy({ disableUnattendedAgents: true }, 'macos-mdm'))
    try {
      service.start()
      service.start()
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      expect(store.listAutomationRuns().map((run) => run.status)).toEqual([
        'dispatch_failed',
        'dispatch_failed',
        'dispatch_failed'
      ])
      expect(notices.sort()).toEqual([automation.id, other.id].sort())
      expect(launch).not.toHaveBeenCalled()
    } finally {
      service.stop()
      installManagedPolicy({ status: 'none' })
    }
  })

  it('reruns the newest unclaimed scheduled run once after a restart within Grace', async () => {
    const { store, automation } = await storeWithAutomation()
    // Orca stopped with two occurrences queued behind a stuck launch.
    const older = store.createAutomationRun(
      automation,
      new Date('2026-11-30T09:00:00Z').getTime(),
      'scheduled'
    )
    const newest = store.createAutomationRun(
      automation,
      new Date('2026-11-30T09:30:00Z').getTime(),
      'scheduled'
    )
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    const launch = vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' }))
    const onRunNotLaunched = vi.fn()
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true },
      terminalObserver: {
        resolveRunTerminal: () => null,
        observeCompletion: () => new Promise(() => {})
      },
      onRunNotLaunched
    })

    service.start()
    const status = (id: string) =>
      store.listAutomationRuns(automation.id).find((run) => run.id === id)?.status
    await vi.waitFor(() => expect(status(newest.id)).toBe('dispatched'))
    expect(status(older.id)).toBe('dispatch_failed')
    expect(launch).toHaveBeenCalledTimes(1)
    expect(onRunNotLaunched).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it('still reruns the scheduled run when a later Run now is queued behind it', async () => {
    const { store, automation } = await storeWithAutomation()
    const scheduled = store.createAutomationRun(
      automation,
      new Date('2026-11-30T09:30:00Z').getTime(),
      'scheduled'
    )
    // The owner pressed Run now because nothing was happening.
    store.createAutomationRun(automation, new Date('2026-11-30T09:30:40Z').getTime(), 'manual')
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    const launch = vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' }))
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true },
      terminalObserver: {
        resolveRunTerminal: () => null,
        observeCompletion: () => new Promise(() => {})
      }
    })

    service.start()
    await vi.waitFor(() =>
      expect(
        store.listAutomationRuns(automation.id).find((run) => run.id === scheduled.id)?.status
      ).toBe('dispatched')
    )
    expect(launch).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it('recovers the other automations when one schedule cannot be evaluated after a restart', async () => {
    const { store, automation: broken } = await storeWithAutomation()
    const healthy = store.createAutomation({
      name: 'Also every half hour',
      prompt: 'Check too',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      rrule: HALF_HOUR,
      dtstart: new Date('2026-11-01T00:00:00Z').getTime()
    })
    const slot = new Date('2026-11-30T09:30:00Z').getTime()
    const brokenRun = store.createAutomationRun(broken, slot, 'scheduled')
    const healthyRun = store.createAutomationRun(healthy, slot, 'scheduled')
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    const occurrence = store.getLatestAutomationOccurrence.bind(store)
    vi.spyOn(store, 'getLatestAutomationOccurrence').mockImplementation((automation, now) => {
      if (automation.id === broken.id) {
        throw new Error('unreadable schedule')
      }
      return occurrence(automation, now)
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const launch = vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' }))
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true },
      terminalObserver: {
        resolveRunTerminal: () => null,
        observeCompletion: () => new Promise(() => {})
      }
    })

    service.start()
    const status = (automationId: string, id: string) =>
      store.listAutomationRuns(automationId).find((run) => run.id === id)?.status
    await vi.waitFor(() => expect(status(healthy.id, healthyRun.id)).toBe('dispatched'))
    await vi.waitFor(() => expect(status(broken.id, brokenRun.id)).toBe('dispatch_failed'))
    service.stop()
  })

  // Why both: an offset already passed leaves the row to the due pass, one still running launches it.
  it.each([0, 150_000])(
    'launches a run created before the schedule advanced exactly once (offset %i ms)',
    async (spreadMs) => {
      vi.setSystemTime(new Date('2026-11-30T09:20:00Z'))
      const { store, automation } = await storeWithAutomation()
      vi.spyOn(store, 'getAutomationScheduleSpreadMs').mockReturnValue(spreadMs)
      // Orca stopped after saving the 09:30 row and before moving the schedule past it.
      const held = store.createAutomationRun(
        automation,
        new Date('2026-11-30T09:30:00Z').getTime(),
        'scheduled'
      )
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
      vi.setSystemTime(new Date('2026-11-30T09:31:00Z'))
      const launch = vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' }))
      const onRunNotLaunched = vi.fn()
      const service = new AutomationService(store, {
        terminalLauncher: { launch, available: () => true },
        terminalObserver: {
          resolveRunTerminal: () => null,
          observeCompletion: () => new Promise(() => {})
        },
        onRunNotLaunched
      })

      service.start()
      await vi.waitFor(() =>
        expect(store.listAutomationRuns(automation.id).map((run) => [run.id, run.status])).toEqual([
          [held.id, 'dispatched']
        ])
      )
      expect(launch).toHaveBeenCalledTimes(1)
      expect(onRunNotLaunched).not.toHaveBeenCalled()
      service.stop()
    }
  )

  it('bounds startup restoration when the early record-store open wedges, and absorbs an already-refused open without retrying', async () => {
    const ensureHost = vi.fn(async (request?: { installWaitMs?: number }) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: install reads only these; its other steps are mocked above
      const deps = {
        resolveClaudeAuthPolicy: () => null,
        resolveLaunchArgs: () => [],
        logger: { warn: () => {}, error: () => {} },
        stateDirectory: testState.dir
      } as never
      await ensureStructuredAgentSessionHost(deps, request)
    })
    // Minimal prototype harness exercising the real startup restoration state machine.
    const makeHarness = (startup: unknown) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prototype harness only exercises prepareStructuredAgentSessionStartupRestoration
      Object.assign(
        Object.create(OrcaRuntimeWithGetStructuredAgentSessionCreateSupport.prototype),
        {
          structuredAgentSessionStartupOpen: startup,
          structuredAgentSessionStartupRestorePromise: null,
          continueAfterStartupRestoration: (p: Promise<void>) => p,
          ensureStructuredAgentSessionHost: ensureHost,
          refreshMobileSessionPtyRecords: vi.fn(async () => {})
        }
      ) as OrcaRuntimeWithGetStructuredAgentSessionCreateSupport

    // 1. A wedged startup.opened promise must time out under the awake deadline and never trigger a late install.
    let resolveWedged!: () => void
    const wedgedOpen = new Promise<void>((resolve) => {
      resolveWedged = resolve
    })
    const wedgedHarness = makeHarness({
      legacySessionTabIds: [],
      persisted: true,
      opened: wedgedOpen
    })
    const restoring = wedgedHarness.prepareStructuredAgentSessionStartupRestoration()
    const timedOut = expect(restoring).rejects.toThrow(
      'The chat host did not start within 120 s. Still waiting on: opening chat record store.'
    )
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_START_WAIT_MS + 1_000)
    await timedOut
    expect(ensureHost).not.toHaveBeenCalled()
    resolveWedged()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ensureHost).not.toHaveBeenCalled()

    // 2. When startup.opened finishes near the deadline, host install shares the remaining budget and abandons cleanly.
    let resolveSlow!: () => void
    const slowOpen = new Promise<void>((resolve) => {
      resolveSlow = resolve
    })
    recordStoreOpens.wedgeNext = true
    const slowHarness = makeHarness({
      legacySessionTabIds: [],
      persisted: true,
      opened: slowOpen
    })
    const restoringSlow = slowHarness.prepareStructuredAgentSessionStartupRestoration()
    const slowTimedOut = expect(restoringSlow).rejects.toThrow(
      'The chat host did not start within 120 s. Still waiting on: opening chat record store.'
    )
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_START_WAIT_MS - 10_000)
    resolveSlow()
    await vi.advanceTimersByTimeAsync(11_000)
    await slowTimedOut
    expect(ensureHost).toHaveBeenCalledTimes(1)
    expect(ensureHost.mock.calls[0]?.[0]).toEqual({ installWaitMs: 10_000 })
    recordStoreOpens.finish()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(installOnJournal).not.toHaveBeenCalled()

    // 3. A startup open that rejects (synchronously or while pending) with a refusal must be absorbed without retrying.
    ensureHost.mockClear()
    const refusal = journalOpenRefusalError(new Error('journal refused'))
    recordStructuredAgentSessionHostInstallRefusal(refusal)
    try {
      let rejectPending!: (error: unknown) => void
      const pendingRefusal = new Promise<void>((_resolve, reject) => {
        rejectPending = reject
      })
      pendingRefusal.catch(() => {})
      const refusedHarness = makeHarness({
        legacySessionTabIds: [],
        persisted: true,
        opened: pendingRefusal
      })
      const restoringRefused = refusedHarness.prepareStructuredAgentSessionStartupRestoration()
      rejectPending(refusal)
      await expect(restoringRefused).resolves.toBeUndefined()
      expect(ensureHost).not.toHaveBeenCalled()
    } finally {
      recordStructuredAgentSessionHostInstallRefusal(null)
    }
  })

  it('gives up on a wedged chat host install and lets the next caller install afresh', async () => {
    recordStoreOpens.wedgeNext = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: install reads only these; its other steps are mocked above
    const deps = {
      resolveClaudeAuthPolicy: () => null,
      resolveLaunchArgs: () => [],
      logger: { warn: () => {}, error: () => {} },
      stateDirectory: testState.dir
    } as never

    const wedged = ensureStructuredAgentSessionHost(deps)
    const failed = expect(wedged).rejects.toThrow(
      'The chat host did not start within 120 s. Still waiting on: opening chat record store.'
    )
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_START_WAIT_MS + 1_000)
    await failed

    await expect(ensureStructuredAgentSessionHost(deps)).resolves.toEqual({ installed: true })
    // The abandoned attempt finishing late never installs a second host.
    recordStoreOpens.finish()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(installOnJournal).toHaveBeenCalledTimes(1)
    // Only the fresh install made a catalog owner; the abandoned one stopped before it.
    expect(catalogOwners.created).toBe(1)
  })
})
