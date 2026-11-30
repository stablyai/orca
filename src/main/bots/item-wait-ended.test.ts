// Each way a linked automation ends writes one `wait_ended` line on its item, through the real
// automation store, scheduler tick and delete paths, and the real items store.
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from '../automations/automation-service'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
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
    items.dispose()
    await closeTestStores()
    vi.useRealTimers()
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
            (facts) => `set wait ${automationWaitLabel(facts, englishTranslate)}`
          )
        }
        const ended = event.kind === 'wait_ended' ? itemWaitEnded(event.data) : null
        return ended
          ? [
              `${itemWaitEndedText(ended, automationWaitLabel(ended, englishTranslate), englishTranslate, sayAutomationRunEnglish)}${ended.chatId ? ` · ${ended.chatId}` : ''}`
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
      'set wait Watching PR #48061',
      'Wait Watching PR #48061 woke when CI finished · item-chat'
    ])
  })

  it('records a wait that woke at its deadline', async () => {
    const by = Date.now() + 1_000
    const automation = watch(by)
    ran(automation.id, 'scheduled', by)
    await tick()
    expect(lines().at(-1)).toBe('Wait Watching PR #48061 woke at its deadline · item-chat')
  })

  it('records a wait that expired unrun', async () => {
    watch(undefined)
    vi.setSystemTime(Date.now() + 31 * 24 * HOUR)
    await tick()
    expect(store.listAutomations()).toEqual([])
    expect(lines().at(-1)).toBe('Wait Watching PR #48061 expired without waking')
  })

  it('records `automations remove` of a wait still waiting as cancelled, with no chat', async () => {
    const automation = watch(Date.now() + 2 * HOUR)
    await deleteAutomationRecordingCancelledWait(runtime(), automation.id, undefined)
    expect(lines().at(-1)).toBe('Wait Watching PR #48061 was cancelled')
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
})
