// Each way a linked automation ends writes one `wait_ended` line on its item, through the real
// automation store, scheduler tick and delete paths, and the real items store.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from '../../automations/automation-service'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import type { AutomationPrecheckResult } from '#shared/automations/history/automation-run'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import { WAIT_EXPIRY_MS } from '#shared/automation-once'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { makeTestBot } from '../core/bot.test-fixture'
import { englishTranslate } from '#shared/i18n/english-translate'
import { sayAutomationRunEnglish } from '#shared/automations/automation-run-row-copy'
import { automationWaitLabel } from '#shared/automations/automation-wait-label'
import { itemWaitEndedText } from '#shared/automations/item-wait-copy'
import { itemWaitEnded, linkedWaitFacts } from '#shared/automations/item-wait-events'
import { botItemActivity } from '#shared/bots/items/bot-item-activity'
import type { BotItemBotActor } from './bot-items-input'
import { eventViewOf } from './bot-items-rows'
import { BotItemsStore } from './bot-items-store'
import { deleteAutomationRecordingCancelledWait } from '../automations/bot-wait-cancel'
import { waitEndEffects, type WaitEndRuntime } from '../automations/bot-waits'

type WaitCancelRuntime = Parameters<typeof deleteAutomationRecordingCancelledWait>[0]
type HostRuntime = WaitEndRuntime & WaitCancelRuntime
type HostAutomations = HostRuntime['parts']['commands']['automations']

const withCalls = ({ parts }: HostRuntime, calls: Partial<HostAutomations>): HostRuntime => ({
  parts: { ...parts, commands: { automations: { ...parts.commands.automations, ...calls } } }
})

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const precheck = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('../../automations/dispatch/precheck-runner', async (actual) => ({
  ...(await actual<object>()),
  runAutomationPrecheck: precheck.run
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
    items.dispose()
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  /** The host's calls, on the real store; `waitEnded` writes the items store as the host does. */
  function runtime(
    inAutomationLane: WaitCancelRuntime['parts']['bots']['inAutomationLane'] = (_id, run) => run()
  ): HostRuntime {
    const show = (id: string) => {
      const found = store.listAutomations().find((automation) => automation.id === id)
      if (!found) {
        throw new Error('Automation not found.')
      }
      return found
    }
    const remove = async (id: string) => {
      show(id)
      store.deleteAutomation(id)
      return { removed: true, id }
    }
    return {
      parts: {
        commands: {
          automations: {
            show,
            listRuns: (id?: string) => store.listAutomationRuns(id),
            delete: remove,
            removeEndedWait: remove
          }
        },
        bots: {
          inAutomationLane,
          botItems: { waitEnded: async (ended) => void items.waitEnded(ended) },
          records: { update: async () => undefined }
        },
        host: {
          openAgentSessionRecordStore: async () => ({ cardsQueuedByAutomation: async () => [] })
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
    const run = store.parts.automations.createAutomationRun(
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
    store.parts.automations.updateAutomationRun({
      runId: run.id,
      status: 'completed',
      sessionKind: 'chat',
      chatSessionId: 'item-chat'
    })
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
      },
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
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

  it('writes wait_ended strictly once and serializes removal on the lane when tick and delete race', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    ran(automation.id, 'event', Date.now())

    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' })),
        available: () => true
      }
    })
    const base = runtime((id, operation) => service.runInAutomationLane(id, operation))
    let inFlight = 0
    let maxConcurrent = 0
    let deleteCalls = 0
    let releaseDelete!: () => void
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve
    })
    const gatedRemove = async (id: string) => {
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
    const racingRuntime = withCalls(base, { delete: gatedRemove, removeEndedWait: gatedRemove })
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

  it.each([
    { removal: 'accepted', launches: 0, ending: 'Wait on PR #48061 was cancelled' },
    {
      removal: 'refused',
      launches: 1,
      ending: 'Wait on PR #48061 woke at its deadline · item-chat'
    }
  ])(
    'launches $launches agents when a removal during the precheck is $removal',
    async ({ removal, launches, ending }) => {
      const passed: AutomationPrecheckResult = {
        command: 'true',
        exitCode: 0,
        timedOut: false,
        durationMs: 1,
        stdout: '',
        stderr: '',
        stdoutTruncated: false,
        stderrTruncated: false,
        startedAt: 1,
        completedAt: 2,
        error: null
      }
      let pass = (): void => {}
      precheck.run.mockReturnValue(
        new Promise<AutomationPrecheckResult>((resolve) => (pass = () => resolve(passed)))
      )
      const automation = watch(Date.now() + TICK_MS)
      store.updateAutomation(automation.id, { precheck: { command: 'true', timeoutSeconds: 3600 } })
      const launch = vi.fn(async () => ({
        sessionKind: 'chat' as const,
        chatSessionId: 'item-chat',
        workspaceId: 'f1',
        terminalSessionId: null,
        completion: Promise.resolve({ status: 'completed' as const, outputSnapshot: null })
      }))
      const service = botService(launch)
      const base = runtime((id, operation) => service.runAutomationRemoval(id, operation))
      service.start()
      try {
        await vi.advanceTimersByTimeAsync(2 * TICK_MS)
        await vi.waitFor(() => expect(precheck.run).toHaveBeenCalledTimes(1))

        const removed = deleteAutomationRecordingCancelledWait(
          withCalls(base, {
            delete: async (id) => {
              if (removal === 'refused') {
                throw new Error('owner changed')
              }
              return await base.parts.commands.automations.delete(id)
            }
          }),
          automation.id,
          undefined
        ).catch(() => null)
        pass()
        await removed
        await service.runInAutomationLane(automation.id, async () => undefined)
        await vi.advanceTimersByTimeAsync(2 * TICK_MS)

        await vi.waitFor(() => expect(lines().at(-1)).toBe(ending))
        expect(launch).toHaveBeenCalledTimes(launches)
        expect(lines()).toHaveLength(2)
      } finally {
        service.stop()
        precheck.run.mockReset()
      }
    }
  )

  it('aborts an in-flight precheck only after removal deletes the automation', async () => {
    let signal: AbortSignal | undefined
    const pending = Promise.withResolvers<null>()
    precheck.run.mockImplementation((args: { signal?: AbortSignal }) => {
      signal = args.signal
      return pending.promise
    })
    const automation = watch(Date.now() + TICK_MS)
    store.updateAutomation(automation.id, { precheck: { command: 'true', timeoutSeconds: 3600 } })
    const service = botService(() => Promise.reject(new Error('unexpected launch')))
    const base = runtime((id, operation) => service.runAutomationRemoval(id, operation))
    const remove = (calls: Partial<HostAutomations>) =>
      deleteAutomationRecordingCancelledWait(withCalls(base, calls), automation.id, undefined)
    service.start()
    try {
      await vi.advanceTimersByTimeAsync(2 * TICK_MS)
      await vi.waitFor(() => expect(precheck.run).toHaveBeenCalledTimes(1))
      await expect(
        remove({ delete: () => Promise.reject(new Error('owner changed')) })
      ).rejects.toThrow('owner changed')
      expect(signal?.aborted).toBe(false)
      await remove({})
      expect(signal?.aborted).toBe(true)
    } finally {
      service.stop()
      pending.resolve(null)
      await service.runInAutomationLane(automation.id, async () => undefined)
      precheck.run.mockReset()
    }
  })

  it('preserves a wait and retries after a skipped refusal when an event send fails transiently before starting a turn', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    const eventAt = Date.now()
    const run = store.parts.automations.createAutomationRun(automation, eventAt, 'event', {
      triggerId: automation.on![0]!.id,
      source: 'github',
      event: 'ci_finished',
      key: 'ci-retry-1',
      subject: PR,
      occurredAt: eventAt
    })
    store.parts.automations.updateAutomationRun({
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
    const skip = store.parts.automations.createAutomationRun(
      automation,
      eventAt,
      'event',
      run.event
    )
    store.parts.automations.updateAutomationRun({
      runId: skip.id,
      status: 'skipped_unavailable',
      error: 'Paused'
    })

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
})
