// Each way a linked automation ends writes one `wait_ended` line on its item, through the real
// automation store, scheduler tick and delete paths, and the real items store.
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from '../automations/automation-service'
import { createBotAutomationDispatcher } from '../automations/bot-automation-launch'
import { AUTOMATION_RUN_CANCELLED_ERROR } from '../../shared/automations/history/automation-run'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import { WAIT_EXPIRY_MS } from '../../shared/automation-once'
import { installManagedPolicy } from '../../shared/orca-profiles/managed-device-policy'
import { parseRawManagedPolicy } from '../../shared/orca-profiles/orca-managed-policy'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { BOT_ITEM_LIMITS } from '../../shared/bots/bot-items'
import { makeTestBot } from './bot.test-fixture'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { sayAutomationRunEnglish } from '../../shared/automations/automation-run-row-copy'
import { automationWaitLabel } from '../../shared/automations/automation-wait-label'
import { itemWaitEndedText } from '../../shared/automations/item-wait-copy'
import { itemWaitEnded, linkedWaitFacts } from '../../shared/automations/item-wait-events'
import { botItemActivity } from '../../shared/bots/bot-item-activity'
import type { BotItemBotActor } from './bot-items-input'
import { eventViewOf } from './bot-items-rows'
import { BotItemsStore } from './bot-items-store'
import { deleteAutomationRecordingCancelledWait } from './bot-wait-cancel'
import { waitEndEffects, type WaitEndRuntime } from './bot-waits'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const TICK_MS = 60_000
const HOUR = 3_600_000
const AGENT: BotItemBotActor = { kind: 'bot', botId: 'b1', chatId: 'item-chat' }
const PR = 'stablyai/orca#48061'

describe('a linked automation ending', () => {
  let store: Awaited<ReturnType<typeof createStore>>
  let items: BotItemsStore
  let uid: string

  beforeEach(async () => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-item-wait-ended-test-'))
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
    vi.setSystemTime(new Date('2026-11-30T08:00:30Z'))
    store = await createStore()
    store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
    items = BotItemsStore.open(':memory:')
    uid = items.add(
      {
        ownerBotId: AGENT.botId,
        chatId: AGENT.chatId,
        source: { kind: 'home', title: null },
        title: 'Header polish',
        status: 'working',
        links: []
      },
      AGENT
    ).uid
  })

  afterEach(async () => {
    installManagedPolicy({ status: 'none' })
    items.dispose()
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  /** The host's calls, on the real store; `waitEnded` writes the items store as the host does. */
  function runtime(): WaitEndRuntime &
    Parameters<typeof deleteAutomationRecordingCancelledWait>[0] {
    const show = (id: string) => {
      const found = store.listAutomations().find((automation) => automation.id === id)
      if (!found) {
        throw new Error('Automation not found.')
      }
      return found
    }
    return {
      showAutomation: show,
      listAutomationRuns: (id?: string) => store.listAutomationRuns(id),
      deleteAutomation: async (id: string) => {
        show(id)
        store.deleteAutomation(id)
        return { removed: true, id }
      },
      bots: { update: async () => undefined },
      inAutomationLane: (_id, operation) => operation(),
      botItems: {
        waitEnded: async (ended) => {
          items.waitEnded(ended)
        }
      }
    }
  }

  /** A PR watch made with `--item`, linked as `bots.items.link` links it. */
  function watch(by: number | undefined) {
    const automation = store.createAutomation({
      name: `PR ${PR}`,
      prompt: 'Read the PR fresh.',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      ...EVENT_ONLY_SCHEDULE,
      bot: {
        botId: AGENT.botId,
        runsIn: 'chat',
        chat: { sessionId: AGENT.chatId },
        resultsTo: 'chat'
      },
      on: (['ci_finished', 'review'] as const).map((event) => ({
        id: event,
        source: 'github' as const,
        event,
        subject: PR
      })),
      once: by === undefined ? {} : { by }
    })
    items.link(uid, [{ kind: 'automation', ref: automation.id }], AGENT, {}, Date.now(), [
      {
        id: automation.id,
        name: automation.name,
        on: automation.on?.map(({ source, event }) => ({ source, event, subject: PR }))
      }
    ])
    return automation
  }

  /** Its one run, finished in the item's chat. */
  function ran(automationId: string, trigger: 'event' | 'scheduled', at: number) {
    const automation = store.listAutomations().find((entry) => entry.id === automationId)!
    const run = store.createAutomationRun(
      automation,
      at,
      trigger,
      trigger === 'event'
        ? {
            triggerId: automation.on![0]!.id,
            source: 'github',
            event: 'ci_finished',
            key: 'ci-1',
            subject: PR,
            occurredAt: at
          }
        : undefined
    )
    store.updateAutomationRun({
      runId: run.id,
      status: 'completed',
      sessionKind: 'chat',
      chatSessionId: 'item-chat'
    })
  }

  async function tick(): Promise<void> {
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' })),
        available: () => true
      }
    })
    service.once = waitEndEffects(runtime(), async () => undefined)
    service.start()
    await vi.advanceTimersByTimeAsync(TICK_MS)
    service.stop()
  }

  /** The Activity lines the item now shows, as every client words them. */
  function lines(): string[] {
    const events = items.events(uid, 0, 50).map(eventViewOf)
    return botItemActivity({ status: 'working', links: [], question: null }, events).flatMap(
      (entry) => {
        if (entry.kind !== 'event') {
          return []
        }
        const { event } = entry
        if (event.kind === 'linked') {
          return linkedWaitFacts(event.data).map(
            (facts) => `set wait ${automationWaitLabel(facts, englishTranslate, 'activity')}`
          )
        }
        const ended = event.kind === 'wait_ended' ? itemWaitEnded(event.data) : null
        return ended
          ? [
              `${itemWaitEndedText(ended, automationWaitLabel(ended, englishTranslate, 'activity'), englishTranslate, sayAutomationRunEnglish)}${ended.chatId ? ` · ${ended.chatId}` : ''}`
            ]
          : []
      }
    )
  }

  it('records a wait that deleted itself after its event run, with the chat it woke', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    ran(automation.id, 'event', Date.now())
    await tick()
    expect(store.listAutomations()).toEqual([])
    expect(lines()).toEqual([
      'set wait on PR #48061',
      'Wait on PR #48061 woke when CI finished · item-chat'
    ])
  })

  it.each(['completed', 'dispatched', 'manual in flight', 'pending', 'unrun', 'stopped'])(
    'retires only finished waits on a restricted restart (%s)',
    async (state) => {
      const due = Date.now() + HOUR
      const wait = watch(state === 'unrun' ? undefined : due)
      if (state === 'manual in flight') {
        ran(wait.id, 'scheduled', due)
      }
      const run =
        state === 'unrun'
          ? null
          : store.createAutomationRun(
              wait,
              due,
              state === 'manual in flight' ? 'manual' : 'scheduled'
            )
      const reattaches = state === 'dispatched' || state === 'manual in flight'
      if (run && state !== 'pending') {
        store.updateAutomationRun({
          runId: run.id,
          status: reattaches ? 'dispatched' : 'completed',
          sessionKind: 'chat',
          chatSessionId: AGENT.chatId
        })
      }
      vi.setSystemTime(wait.createdAt + WAIT_EXPIRY_MS + HOUR)
      const completion = Promise.withResolvers<{ status: 'completed' }>()
      const launch = vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'new' }))
      const service = new AutomationService(store, {
        terminalLauncher: { launch, available: () => true },
        terminalObserver: {
          resolveRunTerminal: (retained) => retained.chatSessionId,
          observeCompletion: () => completion.promise
        }
      })
      service.once = waitEndEffects(runtime(), async () => undefined)
      const ended = () =>
        items
          .events(uid, 0, 50)
          .map(eventViewOf)
          .filter((e) => e.kind === 'wait_ended')
      installManagedPolicy(parseRawManagedPolicy({ disableUnattendedAgents: true }, 'macos-mdm'))
      try {
        service.start()
        if (state === 'stopped') {
          service.stop()
          await vi.advanceTimersByTimeAsync(TICK_MS)
          expect(store.listAutomations().map((entry) => entry.id)).toEqual([wait.id])
          expect(ended()).toEqual([])
          service.start()
        }
        await vi.advanceTimersByTimeAsync(TICK_MS)
        if (reattaches) {
          expect(store.listAutomations().map((entry) => entry.id)).toEqual([wait.id])
          expect(ended()).toEqual([])
          completion.resolve({ status: 'completed' })
        }
        if (run) {
          await vi.waitFor(() => expect(store.listAutomations()).toEqual([]))
        }
        service.stop()
        service.start()
        await vi.advanceTimersByTimeAsync(TICK_MS)
        expect(store.listAutomations().map((entry) => entry.id)).toEqual(run ? [] : [wait.id])
        expect(store.listAutomationRuns(wait.id)).toEqual([])
        expect(launch).not.toHaveBeenCalled()
        if (reattaches || state === 'completed' || state === 'stopped') {
          expect(ended()).toMatchObject([
            { data: { id: wait.id, ending: { kind: 'deadline', at: due }, chatId: AGENT.chatId } }
          ])
        } else {
          expect(ended()).toEqual([])
        }
      } finally {
        service.stop()
      }
    }
  )

  it('records a wait that woke at its deadline', async () => {
    const by = Date.now() + 1_000
    const automation = watch(by)
    ran(automation.id, 'scheduled', by)
    await tick()
    expect(lines().at(-1)).toBe('Wait on PR #48061 woke at its deadline · item-chat')
  })

  it('wakes a bot wait with no deadline once at 7-day expiry instead of expiring silently', async () => {
    const bot = makeTestBot({ id: AGENT.botId, folderWorkspaceId: 'f1' })
    const home: FolderWorkspace = {
      id: 'f1',
      projectGroupId: 'g1',
      name: 'Bot',
      folderPath: '/bot-home',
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
    vi.spyOn(store, 'getBots').mockReturnValue([bot])
    vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([home])
    const sent: string[] = []
    const send = { sessionId: AGENT.chatId, clientMessageId: 'm1', fingerprint: 'f1' }
    const botDispatcher = createBotAutomationDispatcher(
      {
        startConversation: async () => send,
        sendToBotChat: async (_bot, _chatId, text) => {
          sent.push(text)
          return send
        },
        sendToSession: async () => send,
        release: async () => undefined,
        sendToChat: async () => send,
        homeOf: () => 'owner'
      },
      {
        watch: async () => ({
          next: async () => ({ outcome: 'success', message: 'Checked.' }),
          dispose: () => undefined
        }),
        deliver: async () => ({ status: 'completed', outputSnapshot: null }),
        couldNotStart: () => undefined
      }
    )

    const automation = watch(undefined)
    vi.setSystemTime(automation.createdAt + WAIT_EXPIRY_MS + HOUR)
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' })),
        available: () => true
      },
      botDispatcher
    })
    service.once = waitEndEffects(runtime(), async () => undefined)
    service.start()
    try {
      await vi.waitFor(() => {
        expect(sent).toHaveLength(1)
        expect(store.listAutomationRuns(automation.id)[0]?.status).toBe('completed')
      })
      expect(sent[0]).toContain('Read the PR fresh.')
      expect(sent[0]).toContain('nothing you were waiting for came within 7 days')

      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => expect(store.listAutomations()).toEqual([]))
      expect(lines().at(-1)).toBe('Wait on PR #48061 woke at its deadline · item-chat')
    } finally {
      service.stop()
    }
  })

  it('retries an expired bot wait through real persistence once a paused bot resumes', async () => {
    let paused = true
    const home: FolderWorkspace = {
      id: 'f1',
      projectGroupId: 'g1',
      name: 'Bot',
      folderPath: '/bot-home',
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
    vi.spyOn(store, 'getBots').mockImplementation(() => [
      makeTestBot({ id: AGENT.botId, folderWorkspaceId: 'f1', paused })
    ])
    vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([home])
    const sent: string[] = []
    const send = { sessionId: AGENT.chatId, clientMessageId: 'm1', fingerprint: 'f1' }
    const botDispatcher = createBotAutomationDispatcher(
      {
        startConversation: async () => send,
        sendToBotChat: async (_bot, _chatId, text) => {
          sent.push(text)
          return send
        },
        sendToSession: async () => send,
        release: async () => undefined,
        sendToChat: async () => send,
        homeOf: () => 'owner'
      },
      {
        watch: async () => ({
          next: async () => ({ outcome: 'success', message: 'Checked.' }),
          dispose: () => undefined
        }),
        deliver: async () => ({ status: 'completed', outputSnapshot: null }),
        couldNotStart: () => undefined
      }
    )

    const automation = watch(undefined)
    vi.setSystemTime(automation.createdAt + WAIT_EXPIRY_MS + HOUR)
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' })),
        available: () => true
      },
      botDispatcher
    })
    service.once = waitEndEffects(runtime(), async () => undefined)
    service.start()
    try {
      await vi.waitFor(() =>
        expect(store.listAutomationRuns(automation.id)).toMatchObject([
          { status: 'skipped_unavailable', trigger: 'scheduled' }
        ])
      )
      await vi.advanceTimersByTimeAsync(TICK_MS)
      expect(store.listAutomationRuns(automation.id)).toHaveLength(1)
      expect(sent).toHaveLength(0)

      paused = false
      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => {
        expect(sent).toHaveLength(1)
        expect(
          store.listAutomationRuns(automation.id).some((run) => run.status === 'completed')
        ).toBe(true)
      })
      expect(sent[0]).toContain('nothing you were waiting for came within 7 days')

      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => expect(store.listAutomations()).toEqual([]))
      expect(lines().at(-1)).toBe('Wait on PR #48061 woke at its deadline · item-chat')
    } finally {
      service.stop()
    }
  })

  it('records `automations remove` of a wait still waiting as cancelled, with no chat', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    await deleteAutomationRecordingCancelledWait(runtime(), automation.id, undefined)
    expect(lines().at(-1)).toBe('Wait on PR #48061 was cancelled')
  })

  it('reads an older host’s item: bare automation ids and no end lines', () => {
    items.link(uid, [{ kind: 'automation', ref: 'gone-1' }], AGENT)
    const events = items.events(uid, 0, 50).map(eventViewOf)
    const linked = events.find((event) => event.kind === 'linked')!
    expect(linked.data).toEqual({ links: ['automation:gone-1'] })
    expect(linkedWaitFacts(linked.data)).toEqual([])
    expect(itemWaitEnded({ id: 'gone-1' })).toBeNull()
    expect(lines()).toEqual([])
  })

  it('records the run ending once when a claimed wait is deleted before the scheduler tick', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    ran(automation.id, 'event', Date.now())
    const recordCancelled = vi.fn(async () => undefined)
    const rt = { ...runtime(), bots: { update: recordCancelled } }

    await deleteAutomationRecordingCancelledWait(rt, automation.id, undefined)
    await tick()

    expect(recordCancelled).not.toHaveBeenCalled()
    expect(store.listAutomations()).toEqual([])
    expect(lines()).toEqual([
      'set wait on PR #48061',
      'Wait on PR #48061 woke when CI finished · item-chat'
    ])
  })

  it('writes wait_ended strictly once and serializes removal on the lane when tick and delete race', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    ran(automation.id, 'event', Date.now())

    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' })),
        available: () => true
      }
    })
    const base = runtime()
    let inFlight = 0
    let maxConcurrent = 0
    let deleteCalls = 0
    let releaseDelete!: () => void
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve
    })
    const racingRuntime: WaitEndRuntime &
      Parameters<typeof deleteAutomationRecordingCancelledWait>[0] = {
      ...base,
      inAutomationLane: (id, operation) => service.runInAutomationLane(id, operation),
      deleteAutomation: async (id: string) => {
        deleteCalls += 1
        inFlight += 1
        maxConcurrent = Math.max(maxConcurrent, inFlight)
        await deleteGate
        inFlight -= 1
        const present = store.listAutomations().some((entry) => entry.id === id)
        if (!present) {
          return { removed: false, id }
        }
        store.deleteAutomation(id)
        return { removed: true, id }
      }
    }
    service.once = waitEndEffects(racingRuntime, async () => undefined)
    service.start()

    // Start delete in the lane first; while it is suspended, advance the scheduler tick.
    const deleteDone = deleteAutomationRecordingCancelledWait(
      racingRuntime,
      automation.id,
      undefined
    )
    const tickDone = vi.advanceTimersByTimeAsync(TICK_MS)
    await Promise.resolve()
    await Promise.resolve()
    releaseDelete()
    await Promise.all([tickDone, deleteDone])
    service.stop()

    expect(maxConcurrent).toBe(1)
    expect(deleteCalls).toBe(1)
    const endedEvents = items.events(uid, 0, 50).filter((event) => event.kind === 'wait_ended')
    expect(endedEvents).toHaveLength(1)
    expect(lines()).toEqual([
      'set wait on PR #48061',
      'Wait on PR #48061 woke when CI finished · item-chat'
    ])
  })

  it('skips wait_ended when expire or remove sees removed: false', async () => {
    const automation = watch(undefined)
    ran(automation.id, 'event', Date.now())
    const rt: WaitEndRuntime = {
      ...runtime(),
      deleteAutomation: async (id: string) => ({ removed: false, id })
    }
    const effects = waitEndEffects(rt, async () => undefined)
    await effects.expire(automation)
    await effects.remove(automation.id)

    expect(items.events(uid, 0, 50).filter((event) => event.kind === 'wait_ended')).toEqual([])
  })

  it('never writes wait_ended for a recurring automation that stays after runs or is later removed', async () => {
    const recurring = store.createAutomation({
      name: 'Hourly PR check',
      prompt: 'Check PR state.',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      ...EVENT_ONLY_SCHEDULE,
      bot: {
        botId: AGENT.botId,
        runsIn: 'chat',
        chat: { sessionId: AGENT.chatId },
        resultsTo: 'chat'
      },
      on: [{ id: 'ci', source: 'github', event: 'ci_finished', subject: PR }]
    })
    items.link(uid, [{ kind: 'automation', ref: recurring.id }], AGENT, {}, Date.now(), [
      {
        id: recurring.id,
        name: recurring.name,
        on: [{ source: 'github', event: 'ci_finished', subject: PR }]
      }
    ])
    ran(recurring.id, 'event', Date.now())

    await tick()
    await tick()

    expect(store.listAutomations().map((entry) => entry.id)).toEqual([recurring.id])
    expect(items.events(uid, 0, 50).filter((event) => event.kind === 'wait_ended')).toEqual([])

    await deleteAutomationRecordingCancelledWait(runtime(), recurring.id, undefined)
    expect(items.events(uid, 0, 50).filter((event) => event.kind === 'wait_ended')).toEqual([])
  })

  it('writes wait_ended on every linked item beyond the list page cap', async () => {
    const total = BOT_ITEM_LIMITS.listPageMax + 5
    const automation = watch(Date.now() + 2 * HOUR)
    const extraUids: string[] = []
    for (let index = 1; index < total; index += 1) {
      const extraUid = items.add(
        {
          ownerBotId: AGENT.botId,
          chatId: AGENT.chatId,
          source: { kind: 'home', title: null },
          title: `Linked item ${index}`,
          status: 'working',
          links: []
        },
        AGENT
      ).uid
      items.link(extraUid, [{ kind: 'automation', ref: automation.id }], AGENT)
      extraUids.push(extraUid)
    }

    await deleteAutomationRecordingCancelledWait(runtime(), automation.id, undefined)

    for (const linkedUid of [uid, ...extraUids]) {
      const ended = items.events(linkedUid, 0, 50).filter((event) => event.kind === 'wait_ended')
      expect(ended).toHaveLength(1)
    }
  })

  it('does not record a wake when a wait run fails before launching an agent', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    const run = store.createAutomationRun(automation, Date.now(), 'event', {
      triggerId: automation.on![0]!.id,
      source: 'github',
      event: 'ci_finished',
      key: 'ci-fail-1',
      subject: PR,
      occurredAt: Date.now()
    })
    store.updateAutomationRun({
      runId: run.id,
      status: 'dispatch_failed',
      error: 'Could not open workspace'
    })

    await tick()

    expect(store.listAutomations()).toEqual([])
    expect(items.events(uid, 0, 50).filter((event) => event.kind === 'wait_ended')).toEqual([])
    expect(lines()).toEqual(['set wait on PR #48061'])
  })

  it('does not record a wake or cancel when a pre-launch failed wait is deleted directly', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    const run = store.createAutomationRun(automation, Date.now(), 'scheduled')
    store.updateAutomationRun({
      runId: run.id,
      status: 'dispatch_failed',
      error: 'Could not open workspace'
    })
    const recordCancelled = vi.fn(async () => undefined)

    await deleteAutomationRecordingCancelledWait(
      { ...runtime(), bots: { update: recordCancelled } },
      automation.id,
      undefined
    )

    expect(recordCancelled).not.toHaveBeenCalled()
    expect(items.events(uid, 0, 50).filter((event) => event.kind === 'wait_ended')).toEqual([])
  })

  it('still records a wake when a wait run launched its chat before failing', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    const at = Date.now()
    const run = store.createAutomationRun(automation, at, 'event', {
      triggerId: automation.on![0]!.id,
      source: 'github',
      event: 'ci_finished',
      key: 'ci-fail-2',
      subject: PR,
      occurredAt: at
    })
    store.updateAutomationRun({
      runId: run.id,
      status: 'dispatch_failed',
      sessionKind: 'chat',
      chatSessionId: 'item-chat',
      launchedAt: at,
      error: 'Turn interrupted'
    })

    await tick()

    expect(lines()).toEqual([
      'set wait on PR #48061',
      'Wait on PR #48061 woke when CI finished · item-chat'
    ])
  })

  function botService(
    botDispatcher: NonNullable<ConstructorParameters<typeof AutomationService>[1]>['botDispatcher']
  ) {
    const bot = makeTestBot({ id: AGENT.botId, folderWorkspaceId: 'f1' })
    const home: FolderWorkspace = {
      id: 'f1',
      projectGroupId: 'g1',
      name: 'Bot',
      folderPath: '/bot-home',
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
    vi.spyOn(store, 'getBots').mockReturnValue([bot])
    vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([home])
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' })),
        available: () => true
      },
      botDispatcher
    })
    service.once = waitEndEffects(runtime(), async () => undefined)
    return service
  }

  it('preserves a wait and retries after a skipped refusal when an event send fails transiently before starting a turn', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    const eventAt = Date.now()
    const run = store.createAutomationRun(automation, eventAt, 'event', {
      triggerId: automation.on![0]!.id,
      source: 'github',
      event: 'ci_finished',
      key: 'ci-retry-1',
      subject: PR,
      occurredAt: eventAt
    })
    store.updateAutomationRun({
      runId: run.id,
      status: 'dispatch_failed',
      sessionKind: 'chat',
      chatSessionId: 'item-chat',
      launchedAt: eventAt,
      notStarted: true,
      retryableStartFailure: true,
      error: "Orca can't reach this chat's agent"
    })
    // Record an intervening skipped_unavailable retry with the same event key; next retry must still create a fresh pending row.
    const skip = store.createAutomationRun(automation, eventAt, 'event', run.event)
    store.updateAutomationRun({ runId: skip.id, status: 'skipped_unavailable', error: 'Paused' })

    const dispatches: string[] = []
    const service = botService(async ({ run: dispatched }) => {
      dispatches.push(dispatched.id)
      return {
        sessionKind: 'chat',
        chatSessionId: 'item-chat',
        workspaceId: 'f1',
        terminalSessionId: null,
        completion: Promise.resolve({ status: 'completed', outputSnapshot: null })
      }
    })
    service.start()
    try {
      await vi.advanceTimersByTimeAsync(TICK_MS)
      expect(store.listAutomations().map((e) => e.id)).toEqual([automation.id])
      expect(items.events(uid, 0, 50).filter((e) => e.kind === 'wait_ended')).toEqual([])
      expect(dispatches).toEqual([])

      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => {
        expect(dispatches).toHaveLength(1)
        expect(
          store.listAutomationRuns(automation.id).some((entry) => entry.status === 'completed')
        ).toBe(true)
      })

      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => expect(store.listAutomations()).toEqual([]))
      expect(lines()).toEqual([
        'set wait on PR #48061',
        'Wait on PR #48061 woke when CI finished · item-chat'
      ])
    } finally {
      service.stop()
    }
  })

  it('retires a one-time wait after 5 transient start failures with no zombie row and no false wake', async () => {
    watch(Date.now() + TICK_MS)
    let attempts = 0
    const service = botService(async () => {
      attempts += 1
      return {
        sessionKind: 'chat' as const,
        chatSessionId: 'item-chat',
        workspaceId: 'f1',
        terminalSessionId: null,
        completion: Promise.resolve({
          status: 'dispatch_failed' as const,
          notStarted: true as const,
          retryableStartFailure: true as const,
          error: "Orca can't reach this chat's agent"
        })
      }
    })
    service.start()
    try {
      await vi.advanceTimersByTimeAsync(2 * HOUR)
      await vi.waitFor(() => {
        expect(attempts).toBe(5)
        expect(store.listAutomations()).toEqual([])
      })
      expect(items.events(uid, 0, 50).filter((e) => e.kind === 'wait_ended')).toEqual([])
      expect(lines()).toEqual(['set wait on PR #48061'])

      // A cancelled run must ignore late retryableStartFailure flags so it never re-schedules.
      const cancelledWait = watch(Date.now() + 2 * HOUR)
      const cancelledRun = store.createAutomationRun(cancelledWait, Date.now(), 'scheduled')
      store.updateAutomationRun({
        runId: cancelledRun.id,
        status: 'dispatch_failed',
        error: AUTOMATION_RUN_CANCELLED_ERROR
      })
      const afterLate = store.updateAutomationRun({
        runId: cancelledRun.id,
        status: 'dispatch_failed',
        notStarted: true,
        retryableStartFailure: true,
        error: "Orca can't reach this chat's agent"
      })
      expect(afterLate.retryableStartFailure).toBeUndefined()
      expect(afterLate.notStarted).toBeUndefined()
    } finally {
      service.stop()
    }
  })
})
