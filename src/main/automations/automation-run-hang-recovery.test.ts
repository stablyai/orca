import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import type { AutomationServiceOptions } from './automation-service-options'
import { createBotAutomationDispatcher, type BotAutomationSessions } from './bot-automation-launch'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import type { BotRunSend, BotTurnEnd } from '../bots/runs/bot-run-turn-watch'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import './run-history/automation-run-cancel'
import '../runtime/agent-session/installation/structured-agent-session-host-assembly'
import '../runtime/agent-session/installation/structured-agent-session-host-refusal'
import '../runtime/agent-session/installation/structured-agent-session-runtime'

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
    resultsTo?: AutomationBotTarget['resultsTo']
  } = {}
) {
  const runsIn = opts.runsIn ?? 'new'
  const { store, automation } = await storeWithAutomation({
    botId: bot.id,
    runsIn,
    resultsTo: opts.resultsTo ?? 'chat'
  })
  vi.spyOn(store, 'getBots').mockReturnValue([bot])
  vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([BOT_HOME])
  const opens: (() => void)[] = []
  const sent: string[] = []
  const withdrawn: string[] = []
  const send: BotRunSend = { sessionId: 's1', clientMessageId: 'm1', fingerprint: 'f' }
  const release = vi.fn(async () => {})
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
    release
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
    botDispatcher: createBotAutomationDispatcher(
      sessions,
      results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    ),
    ...(opts.onRunNotLaunched ? { onRunNotLaunched: opts.onRunNotLaunched } : {})
  })
  return { store, automation, service, opens, sent, withdrawn, results, release }
}

describe('a run that never launches', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-hang-test-'))
    // The step limits count awake time, which reads the monotonic clock too.
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'performance']
    })
    vi.setSystemTime(new Date('2026-11-30T09:31:00Z'))
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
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

  it('keeps a queued run in its original workspace history after a retarget and restart', async () => {
    const { store, automation } = await storeWithAutomation()
    const held = store.parts.automations.createAutomationRun(
      automation,
      Date.parse('2026-11-30T09:30:00Z'),
      'scheduled'
    )
    store.addRepo({
      id: 'r2',
      path: '/second',
      displayName: 'second',
      badgeColor: '#fff',
      addedAt: 2
    })
    store.updateAutomation(automation.id, {
      projectId: 'r2',
      workspaceMode: 'existing',
      workspaceId: 'r2::wt2'
    })
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    await closeTestStores()
    const reopened = await createStore()
    const launch = vi.fn(async () => ({ workspaceId: 'r2::wt2', terminalSessionId: 'tab-2' }))
    const service = new AutomationService(reopened, {
      terminalLauncher: { launch, available: () => true }
    })
    service.start()
    try {
      await vi.waitFor(() =>
        expect(reopened.listAutomationRuns(automation.id)[0]?.status).toBe('skipped_unavailable')
      )
      expect(launch).not.toHaveBeenCalled()
      expect(reopened.listAutomationRuns(automation.id)[0]).toMatchObject({
        id: held.id,
        workspaceId: 'r1::wt1',
        status: 'skipped_unavailable',
        errorCode: 'destinationChanged'
      })
    } finally {
      service.stop()
    }
  })

  it('reruns the newest unclaimed scheduled run once after a restart within Grace', async () => {
    const { store, automation } = await storeWithAutomation()
    // Orca stopped with two occurrences queued behind a stuck launch.
    const older = store.parts.automations.createAutomationRun(
      automation,
      new Date('2026-11-30T09:00:00Z').getTime(),
      'scheduled'
    )
    const newest = store.parts.automations.createAutomationRun(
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

  it('launches a queued run with the prompt and the result place of the same version after an edit', async () => {
    const { store, automation, service, sent, results } = await botAutomationService({
      runsIn: 'chat',
      resultsTo: { channel: 'C_OLD' }
    })
    const held = store.parts.automations.createAutomationRun(
      automation,
      Date.parse('2026-11-30T09:30:00Z'),
      'scheduled'
    )
    const resultsTo = { channel: 'C_NEW' }
    store.updateAutomation(automation.id, {
      prompt: 'Check the private one',
      bot: { botId: bot.id, runsIn: 'chat', resultsTo }
    })
    service.start()
    await vi.advanceTimersByTimeAsync(61_000)
    await vi.waitFor(() => expect(results.deliver).toHaveBeenCalledTimes(1))
    expect(sent).toEqual(['Check the private one'])
    expect(results.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ target: expect.objectContaining({ resultsTo }) })
    )
    // What a later restart reads to deliver it.
    expect(store.listAutomationRuns(automation.id)).toMatchObject([
      { id: held.id, bot: { botId: bot.id, resultsTo }, resultsTo }
    ])
    service.stop()
  })

  it('does not launch an edited prompt for a queued occurrence removed before restart', async () => {
    const { store, automation } = await storeWithAutomation()
    const held = store.parts.automations.createAutomationRun(
      automation,
      Date.parse('2026-11-30T09:30:00Z'),
      'scheduled'
    )
    store.updateAutomation(automation.id, {
      prompt: 'Tomorrow only',
      rrule: '0 12 * * *',
      dtstart: Date.parse('2026-12-01T12:00:00Z')
    })
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    await closeTestStores()
    const reopened = await createStore()
    const launch = vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' }))
    const onRunNotLaunched = vi.fn()
    const service = new AutomationService(reopened, {
      terminalLauncher: { launch, available: () => true },
      onRunNotLaunched
    })
    service.start()
    try {
      await vi.waitFor(() =>
        expect(reopened.listAutomationRuns(automation.id)).toMatchObject([
          { id: held.id, status: 'skipped_unavailable', errorCode: 'automationChanged' }
        ])
      )
      expect(launch).not.toHaveBeenCalled()
      expect(onRunNotLaunched).not.toHaveBeenCalled()
    } finally {
      service.stop()
    }
  })

  // Why both: an offset already passed leaves the row to the due pass, one still running launches it.
  it.each([0, 150_000])(
    'launches a run created before the schedule advanced exactly once (offset %i ms)',
    async (spreadMs) => {
      vi.setSystemTime(new Date('2026-11-30T09:20:00Z'))
      const { store, automation } = await storeWithAutomation()
      vi.spyOn(store.parts.automations, 'getAutomationScheduleSpreadMs').mockReturnValue(spreadMs)
      // Orca stopped after saving the 09:30 row and before moving the schedule past it.
      const held = store.parts.automations.createAutomationRun(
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
})
