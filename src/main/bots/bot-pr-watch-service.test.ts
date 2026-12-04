import { describe, expect, it } from 'vitest'
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { isActiveManagedPrWatch } from '../../shared/automations/automation-pr-watch'
import type { Bot } from '../../shared/bot-types'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import { connectorTriggers } from '../connector-cloud/connector-triggers'
import { botAndTriggerFields } from '../persistence/scheduling-automations/automation-bot-trigger-fields'
import { copyRuntimeAutomationPatchValues } from '../runtime/integrations/automations/runtime-automation-update-value'
import { BotPrWatchService } from './bot-pr-watch-service'

const BASE_NOW = Date.parse('2026-12-03T20:00:00Z')
const PR = 'stablyai/orca#1199'
const SHA_1 = '1111111111111111111111111111111111111111'
const SHA_2 = '2222222222222222222222222222222222222222'

function createHarness(options?: {
  createDelayMs?: number
  emptyCache?: boolean
  fetchPrDraft?: (pr: string) => Promise<boolean | null>
}) {
  let now = BASE_NOW
  let seq = 0
  let createCalls = 0
  let updateCalls = 0
  const automations: Automation[] = []
  const handOffs: { itemUid: string; message: string }[] = []
  const deletedIds: string[] = []
  let prCache: Record<string, { data: PRInfo | null; fetchedAt: number }> = options?.emptyCache
    ? {}
    : {
        'pr-1': {
          fetchedAt: BASE_NOW,
          data: {
            number: 1199,
            title: 'PR watcher',
            state: 'open',
            url: 'https://github.com/stablyai/orca/pull/1199',
            headRefName: 'feat/pr-watch',
            headSha: SHA_1
          } as PRInfo
        }
      }
  const bots = [
    { id: 'bot-1', name: 'builder', agent: 'claude', github: {} } as unknown as Bot,
    { id: 'bot-2', name: 'reviewer', agent: 'codex', github: {} } as unknown as Bot
  ]

  const service = new BotPrWatchService({
    bots: () => bots,
    automations: () => automations,
    settings: () => ({}),
    githubCache: () => ({ pr: prCache }),
    fetchPrDraft: options?.fetchPrDraft,
    createAutomation: async (input: AutomationCreateInput) => {
      createCalls += 1
      if (options?.createDelayMs) {
        await new Promise((r) => setTimeout(r, options.createDelayMs))
      }
      if (input.creationKey) {
        const dup = automations.find((a) => a.creationKey === input.creationKey)
        if (dup) {
          return dup
        }
      }
      const created: Automation = {
        id: `auto-${++seq}`,
        ...(input.creationKey ? { creationKey: input.creationKey } : {}),
        name: input.name,
        prompt: input.prompt,
        precheck: null,
        agentId: input.agentId,
        projectId: input.projectId,
        executionTargetType: 'local',
        executionTargetId: 'local',
        schedulerOwner: 'local_host_service',
        workspaceMode: input.workspaceMode,
        workspaceId: null,
        baseBranch: null,
        reuseSession: false,
        timezone: input.timezone,
        rrule: input.rrule,
        dtstart: input.dtstart,
        enabled: input.enabled ?? true,
        nextRunAt: input.dtstart,
        missedRunPolicy: 'run_once_within_grace',
        missedRunGraceMinutes: 720,
        createdAt: now,
        updatedAt: now,
        ...botAndTriggerFields(input)
      }
      automations.push(created)
      return created
    },
    updateAutomation: async (id: string, updates: AutomationUpdateInput) => {
      updateCalls += 1
      const idx = automations.findIndex((entry) => entry.id === id)
      const patch: AutomationUpdateInput = {}
      copyRuntimeAutomationPatchValues(updates, patch)
      const updated = { ...automations[idx]!, ...patch, updatedAt: now }
      automations[idx] = updated
      return updated
    },
    deleteAutomation: async (id: string) => {
      const idx = automations.findIndex((entry) => entry.id === id)
      if (idx !== -1) {
        automations.splice(idx, 1)
        deletedIds.push(id)
        return { removed: true }
      }
      return { removed: false }
    },
    handOffItem: async (itemUid, message) => {
      handOffs.push({ itemUid, message })
    },
    inAutomationLane: async (_id, op) => await op(),
    now: () => now
  })

  return {
    service,
    automations,
    handOffs,
    deletedIds,
    prCache,
    getCreateCalls: () => createCalls,
    getUpdateCalls: () => updateCalls,
    setHeadSha: (headSha: string) => {
      // Host store replaces the cache record on each write (invalidating WeakMap URL indexes).
      prCache = {
        ...prCache,
        'pr-1': { ...prCache['pr-1']!, data: { ...prCache['pr-1']!.data!, headSha } }
      }
    },
    setNow: (value: number) => {
      now = value
    }
  }
}

describe('BotPrWatchService', () => {
  it('persists rollback-safe enabled:false + prWatch.active:true, pauses on cap, and resumes on owner reply', async () => {
    const h = createHarness()
    const item = {
      uid: 'item-1',
      ownerBotId: 'bot-1',
      chatId: 'chat-1',
      status: 'working' as const,
      lastEventId: 10
    }

    const watch = await h.service.armForItemLink(item, PR)
    expect(watch?.enabled).toBe(false)
    expect(isActiveManagedPrWatch(watch!)).toBe(true)
    expect(connectorTriggers(h.automations).length).toBeGreaterThan(0)
    expect(watch?.prWatch?.knownHeadSha).toBe(SHA_1)
    expect(watch?.prWatch?.lastOwnerEventId).toBe(10)

    const makeFail = (key: string, prHeadSha = SHA_1): AutomationRunEvent => ({
      triggerId: watch!.on![0]!.id,
      source: 'github',
      event: 'ci_failed',
      key,
      subject: PR,
      prHeadSha,
      occurredAt: BASE_NOW + 1000
    })

    expect((await h.service.admitEvent(h.automations[0]!, makeFail('k1', SHA_1))).action).toBe(
      'run'
    )
    h.setHeadSha(SHA_2)
    expect((await h.service.admitEvent(h.automations[0]!, makeFail('k2', SHA_2))).action).toBe(
      'run'
    )
    expect(h.automations[0]!.prWatch?.knownHeadSha).toBe(SHA_2)
    expect((await h.service.admitEvent(h.automations[0]!, makeFail('k3', SHA_2))).action).toBe(
      'run'
    )
    expect((await h.service.admitEvent(h.automations[0]!, makeFail('k4', SHA_2))).action).toBe(
      'skip'
    )
    expect(h.handOffs).toHaveLength(1)
    expect(h.automations[0]!.prWatch?.pausedReason).toBe('ci_conflict_cap')
    expect(isActiveManagedPrWatch(h.automations[0]!)).toBe(false)
    expect(connectorTriggers(h.automations)).toHaveLength(0)

    // Owner reply resumes active flag, resets counters, and advances persisted lastOwnerEventId.
    await h.service.onOwnerActivity('item-1', 15)
    expect(isActiveManagedPrWatch(h.automations[0]!)).toBe(true)
    expect(h.automations[0]!.prWatch?.pausedReason).toBeUndefined()
    expect(h.automations[0]!.prWatch?.ciConflictCycles).toBe(0)
    expect(h.automations[0]!.prWatch?.lastOwnerEventId).toBe(15)
    expect((await h.service.admitEvent(h.automations[0]!, makeFail('k5', SHA_2))).action).toBe(
      'run'
    )

    await h.service.onItemClosed('item-1')
    expect(h.automations).toHaveLength(0)
  })

  it('fetches Draft status once on empty cache, skips no-op pr_ready writes, and routes competing once waits', async () => {
    let draftFetches = 0
    const h = createHarness({
      emptyCache: true,
      fetchPrDraft: async () => {
        draftFetches += 1
        return true
      }
    })
    const watch = await h.service.armForItemLink(
      { uid: 'item-draft', ownerBotId: 'bot-1', chatId: 'chat-1', status: 'working' },
      PR
    )
    const ev = (event: AutomationRunEvent['event'], key: string): AutomationRunEvent => ({
      triggerId: watch!.on![0]!.id,
      source: 'github',
      event,
      key,
      subject: PR,
      occurredAt: BASE_NOW + 1000
    })

    // First CI event fetches Draft=true once, persists prDraft:true, and skips.
    expect((await h.service.admitEvent(h.automations[0]!, ev('ci_failed', 'd1'))).action).toBe(
      'skip'
    )
    expect(draftFetches).toBe(1)
    expect(h.automations[0]!.prWatch?.prDraft).toBe(true)
    // Second CI event reuses persisted prDraft:true with zero extra fetches or writes.
    const writesBefore = h.getUpdateCalls()
    expect((await h.service.admitEvent(h.automations[0]!, ev('ci_failed', 'd2'))).action).toBe(
      'skip'
    )
    expect(draftFetches).toBe(1)
    expect(h.getUpdateCalls()).toBe(writesBefore)

    // pr_ready marks prDraft:false once; a duplicate pr_ready does zero writes.
    expect((await h.service.admitEvent(h.automations[0]!, ev('pr_ready', 'r1'))).action).toBe(
      'skip'
    )
    expect(h.automations[0]!.prWatch?.prDraft).toBe(false)
    const writesAfterReady = h.getUpdateCalls()
    expect((await h.service.admitEvent(h.automations[0]!, ev('pr_ready', 'r2'))).action).toBe(
      'skip'
    )
    expect(h.getUpdateCalls()).toBe(writesAfterReady)

    // Two competing one-shot watches on the same PR: only the newer one admits.
    const olderOnce: Automation = {
      ...h.automations[0]!,
      id: 'once-old',
      enabled: true,
      once: { by: BASE_NOW + 60_000 },
      prWatch: undefined,
      createdAt: BASE_NOW + 100,
      updatedAt: BASE_NOW + 100
    }
    const newerOnce: Automation = {
      ...olderOnce,
      id: 'once-new',
      createdAt: BASE_NOW + 200,
      updatedAt: BASE_NOW + 200
    }
    h.automations.push(olderOnce, newerOnce)
    expect((await h.service.admitEvent(olderOnce, ev('ci_failed', 'o1'))).action).toBe('skip')
    expect((await h.service.admitEvent(newerOnce, ev('ci_failed', 'o2'))).action).toBe('run')
  })

  it('coalesces concurrent armForItemLink calls into a single automation', async () => {
    const h = createHarness({ createDelayMs: 10 })
    const item = {
      uid: 'item-concurrent',
      ownerBotId: 'bot-1',
      chatId: 'chat-1',
      status: 'working' as const
    }
    const results = await Promise.all(
      Array.from({ length: 20 }, () => h.service.armForItemLink(item, PR))
    )
    expect(h.getCreateCalls()).toBe(1)
    expect(h.automations).toHaveLength(1)
    expect(new Set(results.map((r) => r?.id)).size).toBe(1)
  })

  it('wakes strictly one bot on pr_merged across competing watches and survives crash before delete', async () => {
    const h = createHarness()
    const w1 = await h.service.armForItemLink(
      { uid: 'item-1', ownerBotId: 'bot-1', chatId: 'chat-1', status: 'working' },
      PR
    )
    h.setNow(BASE_NOW + 5_000)
    const w2 = await h.service.armForItemLink(
      { uid: 'item-2', ownerBotId: 'bot-2', chatId: 'chat-2', status: 'working' },
      PR
    )
    const merged = (w: Automation, key: string): AutomationRunEvent => ({
      triggerId: w.on![0]!.id,
      source: 'github',
      event: 'pr_merged',
      key,
      subject: PR,
      occurredAt: BASE_NOW + 6_000
    })

    const res = await h.service.admitEvent(w2!, merged(w2!, 'm-2'))
    expect(res.action).toBe('run_and_delete')
    expect(res.automation?.prWatch?.terminal).toBe(true)
    expect(h.automations.find((a) => a.id === w1!.id)).toBeUndefined()
    const persistedW2 = h.automations.find((a) => a.id === w2!.id)!
    expect(isActiveManagedPrWatch(persistedW2)).toBe(false)

    expect((await h.service.admitEvent(w1!, merged(w1!, 'm-1'))).action).toBe('skip')
    expect((await h.service.admitEvent(persistedW2, merged(w2!, 'm-2-replay'))).action).toBe('skip')

    const rearmed = await h.service.armForItemLink(
      { uid: 'item-2', ownerBotId: 'bot-2', chatId: 'chat-2', status: 'working' },
      PR
    )
    expect(rearmed?.id).not.toBe(w2!.id)
    expect(isActiveManagedPrWatch(rearmed!)).toBe(true)
  })
})
