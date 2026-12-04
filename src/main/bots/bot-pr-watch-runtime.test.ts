import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import { BotSchema, type Bot } from '../../shared/bot-types'
import {
  defaultPrWatchSettings,
  type PrWatchSettings
} from '../../shared/settings/pr-watch-settings'
import type { BotItemBotActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'
import type {
  BotPrWatchLiveMeta,
  BotPrWatchStoreHandle,
  PrCacheRecord,
  TriggerDelivery
} from './bot-pr-watch-delivery'
import type { BotPrWatchSettings } from './bot-pr-watch-policy'
import { BotPrWatchRuntime } from './bot-pr-watch-runtime'
import { botPrWatchAutomationId } from './bot-pr-watch-triggers'

const NOW = 1_700_000_000_000

function makeBot(id: string, overrides: Partial<Bot> = {}): Bot {
  return BotSchema.parse({
    id,
    name: id,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: {},
    chatSessionId: `chat-${id}`,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  })
}

function asyncStore(store: BotItemsStore): BotPrWatchStoreHandle {
  return {
    prWatchByPr: async (pr) => store.prWatchByPr(pr),
    prWatchArm: async (i) => store.prWatchArm(i),
    prWatchUpdate: async (b, pr, p) => store.prWatchUpdate(b, pr, p),
    prWatchMarkTerminal: async (pr, r, k, now) => store.prWatchMarkTerminal(pr, r, k, now),
    prWatchSync: async (s, now) => store.prWatchSync(s, now)
  }
}

function delivery(
  botId: string,
  triggerId: string,
  event: Partial<Exclude<TriggerDelivery['event'], { webhook: unknown }>> & { key: string }
): TriggerDelivery {
  return {
    kind: 'trigger',
    deliveryId: `del-${event.key}`,
    expiresAt: NOW + 60_000,
    automationId: botPrWatchAutomationId(botId),
    triggerId,
    botId,
    conversation: { source: 'github', externalId: 'gh-1' },
    event: {
      actorId: 'gh-user-1',
      actor: 'alice',
      subject: 'acme/app#42',
      url: 'https://github.com/acme/app/pull/42',
      occurredAt: NOW,
      ...event
    }
  }
}

describe('BotPrWatchRuntime', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

  function harness(opts: { prWatch?: PrWatchSettings; bots?: Bot[] } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pr-watch-rt-'))
    dirs.push(dir)
    const store = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
    let clock = NOW
    let cache: PrCacheRecord = {}
    let automations: Pick<Automation, 'enabled' | 'bot' | 'on' | 'once' | 'dtstart'>[] = []
    let settings: BotPrWatchSettings = {
      prWatch: opts.prWatch ?? defaultPrWatchSettings(),
      prBotAuthorOverrides: []
    }
    let metaResult: BotPrWatchLiveMeta | null = { draft: false, headSha: 'aaa111', state: 'open' }
    let metaCalls = 0
    let triggerChanges = 0
    const wakes: {
      botId: string
      chatId: string
      text: string
      key: string
      dbPausedBefore: string | null
    }[] = []
    const handoffs: { itemUid: string; message: string; dbPausedBefore: string | null }[] = []
    const bots = opts.bots ?? [makeBot('bot-a'), makeBot('bot-b')]

    const runtime = new BotPrWatchRuntime({
      bots: () => bots,
      botsEnabled: () => true,
      automations: () => automations,
      settings: () => settings,
      githubCache: () => ({ pr: cache }),
      existingStore: async () => asyncStore(store),
      includeGitHub2: () => true,
      fetchPrMeta: async () => {
        metaCalls++
        return metaResult
      },
      wakeBot: async (bot, chatId, text, key) => {
        const cur = store.prWatchByPr('acme/app#42').find((w) => w.botId === bot.id)
        wakes.push({ botId: bot.id, chatId, text, key, dbPausedBefore: cur?.pausedReason ?? null })
        return true
      },
      handOffItem: async (itemUid, message) => {
        const cur = store.prWatchByPr('acme/app#42').find((w) => w.itemUid === itemUid)
        handoffs.push({ itemUid, message, dbPausedBefore: cur?.pausedReason ?? null })
      },
      now: () => clock
    })
    runtime.onTriggersChanged(() => {
      triggerChanges++
    })

    return {
      store,
      runtime,
      wakes,
      handoffs,
      get metaCalls() {
        return metaCalls
      },
      get triggerChanges() {
        return triggerChanges
      },
      setClock: (t: number) => (clock = t),
      setCache: (c: PrCacheRecord) => (cache = c),
      setMeta: (m: BotPrWatchLiveMeta | null) => (metaResult = m),
      setAutomations: (a: typeof automations) => (automations = a),
      setSettings: (s: typeof settings) => (settings = s),
      dispose: () => {
        runtime.dispose()
        store.dispose()
      }
    }
  }

  it('recovers watches on start, enforces single-owner and explicit watch-pr precedence, and persists pause/terminal BEFORE dispatch', async () => {
    const h = harness()
    try {
      const botA: BotItemBotActor = { kind: 'bot', botId: 'bot-a', chatId: 'chat-a' }
      const botB: BotItemBotActor = { kind: 'bot', botId: 'bot-b', chatId: 'chat-b' }
      const itemA = h.store.add(
        {
          ownerBotId: 'bot-a',
          chatId: 'chat-a',
          source: { kind: 'home', title: null },
          title: 'Work A',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#42' }]
        },
        botA
      )
      h.runtime.start()
      await h.runtime.flush()
      expect(
        h.runtime.triggers().some((t) => t.botId === 'bot-a' && t.id === 'bpw:ci_failed')
      ).toBe(true)
      expect(h.triggerChanges).toBeGreaterThan(0)

      // Add a newer bot-b watch on the same PR -> bot-b becomes single owner.
      h.setClock(NOW + 10_000)
      const itemB = h.store.add(
        {
          ownerBotId: 'bot-b',
          chatId: 'chat-b',
          source: { kind: 'home', title: null },
          title: 'Work B',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#42' }]
        },
        botB
      )
      h.runtime.onItemsChanged({ itemUids: { 'bot-b': [itemB.uid] } })
      await h.runtime.flush()

      // Non-owner bot-a delivery drops with zero wake and zero fetchPrMeta; owner bot-b wakes.
      await h.runtime.handleTriggerDelivery(
        delivery('bot-a', 'bpw:ci_failed', { key: 'k-ci-1', occurredAt: NOW + 11_000 })
      )
      expect(h.wakes).toHaveLength(0)
      expect(h.metaCalls).toBe(0)

      await h.runtime.handleTriggerDelivery(
        delivery('bot-b', 'bpw:ci_failed', { key: 'k-ci-1', occurredAt: NOW + 11_000 })
      )
      expect(h.wakes).toHaveLength(1)
      expect(h.wakes[0]?.botId).toBe('bot-b')
      expect(h.wakes[0]?.chatId).toBe('chat-b')

      // Duplicate key is deduplicated cleanly.
      await h.runtime.handleTriggerDelivery(
        delivery('bot-b', 'bpw:ci_failed', { key: 'k-ci-1', occurredAt: NOW + 11_000 })
      )
      expect(h.wakes).toHaveLength(1)

      // Explicit watch-pr automation suppresses passive wakes for ALL bots.
      h.setAutomations([
        {
          enabled: true,
          bot: { botId: 'bot-a', runsIn: 'chat', resultsTo: 'chat' },
          on: [{ id: 't1', source: 'github', event: 'ci_failed', subject: 'acme/app#42' }]
        }
      ])
      await h.runtime.handleTriggerDelivery(
        delivery('bot-b', 'bpw:ci_failed', { key: 'k-ci-explicit', occurredAt: NOW + 12_000 })
      )
      expect(h.wakes).toHaveLength(1)
      h.setAutomations([])

      // Pause-before-dispatch: 4th CI failure persists pausedReason='ci_conflict_cap' BEFORE handOffItem runs.
      h.store.prWatchUpdate('bot-b', 'acme/app#42', { ciCycles: 3, updatedAt: NOW + 12_000 })
      await h.runtime.handleTriggerDelivery(
        delivery('bot-b', 'bpw:ci_failed', { key: 'k-ci-cap', occurredAt: NOW + 13_000 })
      )
      expect(h.handoffs).toHaveLength(1)
      expect(h.handoffs[0]?.itemUid).toBe(itemB.uid)
      expect(h.handoffs[0]?.dbPausedBefore).toBe('ci_conflict_cap')
      expect(h.wakes).toHaveLength(1)

      // Terminal-before-dispatch: bot-a (now sole active watch) merges -> SQLite already has 'merged' BEFORE wakeBot runs.
      h.setClock(NOW + 14_000)
      await h.runtime.handleTriggerDelivery(
        delivery('bot-a', 'bpw:pr_merged', { key: 'k-merged', occurredAt: NOW + 14_000 })
      )
      expect(h.wakes).toHaveLength(2)
      expect(h.wakes[1]?.botId).toBe('bot-a')
      expect(h.wakes[1]?.dbPausedBefore).toBe('merged')
      expect(h.store.prWatchByPr('acme/app#42').every((w) => w.pausedReason === 'merged')).toBe(
        true
      )
      expect(h.runtime.triggers()).toEqual([])
      expect(itemA.uid).toBeTruthy()
    } finally {
      h.dispose()
    }
  })

  it('enforces Draft fail-closed with 5m retry cooldown, fresh cache reuse, review-bot toggle, and mode switches', async () => {
    const h = harness({ bots: [makeBot('bot-a')] })
    try {
      const botA: BotItemBotActor = { kind: 'bot', botId: 'bot-a', chatId: 'chat-a' }
      h.store.add(
        {
          ownerBotId: 'bot-a',
          chatId: 'chat-a',
          source: { kind: 'home', title: null },
          title: 'PR work',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#42' }]
        },
        botA
      )
      h.runtime.start()
      await h.runtime.flush()

      // Review-bot comment drops before fetchPrMeta by default.
      await h.runtime.handleTriggerDelivery(
        delivery('bot-a', 'bpw:comment', {
          key: 'k-bot-1',
          actor: 'coderabbitai[bot]',
          occurredAt: NOW + 1_000
        })
      )
      expect(h.wakes).toHaveLength(0)
      expect(h.metaCalls).toBe(0)

      // Failed Draft lookup fails closed and throttles retries for 5 minutes.
      h.setMeta(null)
      await h.runtime.handleTriggerDelivery(
        delivery('bot-a', 'bpw:ci_failed', { key: 'k-fail-1', occurredAt: NOW + 2_000 })
      )
      expect(h.wakes).toHaveLength(0)
      expect(h.metaCalls).toBe(1)

      h.setClock(NOW + 60_000)
      await h.runtime.handleTriggerDelivery(
        delivery('bot-a', 'bpw:ci_failed', { key: 'k-fail-2', occurredAt: NOW + 60_000 })
      )
      expect(h.metaCalls).toBe(1)

      // Fresh githubCache (<= 60s) satisfies Draft check with zero fetchPrMeta calls, and reviewBotComments=true allows bot review.
      h.setCache({
        'acme/app#42': {
          fetchedAt: NOW + 60_000,
          data: {
            url: 'https://github.com/acme/app/pull/42',
            state: 'open',
            headSha: 'aaa111'
          }
        }
      })
      h.setSettings({
        prBotAuthorOverrides: [],
        prWatch: {
          ...defaultPrWatchSettings(),
          events: { ...defaultPrWatchSettings().events, reviewBotComments: true }
        }
      })
      await h.runtime.handleTriggerDelivery(
        delivery('bot-a', 'bpw:review', {
          key: 'k-bot-2',
          actor: 'coderabbitai[bot]',
          occurredAt: NOW + 65_000
        })
      )
      expect(h.metaCalls).toBe(1)
      expect(h.wakes).toHaveLength(1)

      // Switching mode to 'show' clears triggers immediately and still tombstones pr_closed without waking.
      h.setSettings({
        prBotAuthorOverrides: [],
        prWatch: { ...defaultPrWatchSettings(), mode: 'show' }
      })
      h.runtime.onBotsOrSettingsChanged()
      expect(h.runtime.triggers()).toEqual([])
      await h.runtime.handleTriggerDelivery(
        delivery('bot-a', 'bpw:pr_closed', { key: 'k-closed', occurredAt: NOW + 70_000 })
      )
      expect(h.wakes).toHaveLength(1)
      expect(h.store.prWatchByPr('acme/app#42')[0]?.pausedReason).toBe('closed')
    } finally {
      h.dispose()
    }
  })
})
