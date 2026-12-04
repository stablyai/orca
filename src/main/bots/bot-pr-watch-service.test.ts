import { describe, expect, it } from 'vitest'
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { Bot } from '../../shared/bot-types'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import { botAndTriggerFields } from '../persistence/scheduling-automations/automation-bot-trigger-fields'
import { copyRuntimeAutomationPatchValues } from '../runtime/integrations/automations/runtime-automation-update-value'
import { BotPrWatchService } from './bot-pr-watch-service'

const BASE_NOW = Date.parse('2026-12-03T20:00:00Z')
const PR = 'stablyai/orca#1199'
const SHA_1 = '1111111111111111111111111111111111111111'
const SHA_2 = '2222222222222222222222222222222222222222'

function createHarness(options?: { createDelayMs?: number }) {
  let now = BASE_NOW
  let seq = 0
  let createCalls = 0
  const automations: Automation[] = []
  const handOffs: { itemUid: string; message: string }[] = []
  const deletedIds: string[] = []
  const prCache: Record<string, { data: PRInfo | null; fetchedAt: number }> = {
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
        // Exercise the real production botAndTriggerFields projection.
        ...botAndTriggerFields(input)
      }
      automations.push(created)
      return created
    },
    updateAutomation: async (id: string, updates: AutomationUpdateInput) => {
      const idx = automations.findIndex((entry) => entry.id === id)
      // Exercise the real RuntimeAutomationController patch-key allowlist.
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
    setNow: (value: number) => {
      now = value
    }
  }
}

describe('BotPrWatchService', () => {
  it('persists prWatch through real runtime patch keys, disables on cap pause, and resumes on owner activity', async () => {
    const h = createHarness()
    const item = {
      uid: 'item-1',
      ownerBotId: 'bot-1',
      chatId: 'chat-1',
      status: 'working' as const,
      lastEventId: 10
    }

    const watch = await h.service.armForItemLink(item, PR)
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

    expect(await h.service.admitEvent(h.automations[0]!, makeFail('k1', SHA_1))).toBe('run')
    h.prCache['pr-1']!.data = { ...h.prCache['pr-1']!.data!, headSha: SHA_2 }
    expect(await h.service.admitEvent(h.automations[0]!, makeFail('k2', SHA_2))).toBe('run')
    expect(h.automations[0]!.prWatch?.knownHeadSha).toBe(SHA_2)
    expect(await h.service.admitEvent(h.automations[0]!, makeFail('k3', SHA_2))).toBe('run')
    expect(await h.service.admitEvent(h.automations[0]!, makeFail('k4', SHA_2))).toBe('skip')
    expect(h.handOffs).toHaveLength(1)
    expect(h.automations[0]!.prWatch?.pausedReason).toBe('ci_conflict_cap')
    // Paused watches are disabled for rollback and cloud delivery safety.
    expect(h.automations[0]!.enabled).toBe(false)

    // Owner reply re-enables, resets counters, and advances persisted lastOwnerEventId.
    await h.service.onOwnerActivity('item-1', 15)
    expect(h.automations[0]!.enabled).toBe(true)
    expect(h.automations[0]!.prWatch?.pausedReason).toBeUndefined()
    expect(h.automations[0]!.prWatch?.ciConflictCycles).toBe(0)
    expect(h.automations[0]!.prWatch?.lastOwnerEventId).toBe(15)
    expect(await h.service.admitEvent(h.automations[0]!, makeFail('k5', SHA_2))).toBe('run')

    await h.service.onItemClosed('item-1')
    expect(h.automations).toHaveLength(0)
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
    expect(w1 && w2).toBeTruthy()

    const merged = (w: Automation, key: string): AutomationRunEvent => ({
      triggerId: w.on![0]!.id,
      source: 'github',
      event: 'pr_merged',
      key,
      subject: PR,
      occurredAt: BASE_NOW + 6_000
    })

    // w2 is newer so it owns PR; admitting pr_merged deletes sibling w1 and marks w2 terminal+disabled.
    expect(await h.service.admitEvent(w2!, merged(w2!, 'm-2'))).toBe('run_and_delete')
    expect(h.automations.find((a) => a.id === w1!.id)).toBeUndefined()
    const persistedW2 = h.automations.find((a) => a.id === w2!.id)!
    expect(persistedW2.enabled).toBe(false)
    expect(persistedW2.prWatch?.terminal).toBe(true)

    // Even if sibling w1's delivery arrived after w2 disabled itself, it cannot wake a second bot.
    expect(await h.service.admitEvent(w1!, merged(w1!, 'm-1'))).toBe('skip')
    // Replaying w2 after a crash before delete also returns skip.
    expect(await h.service.admitEvent(persistedW2, merged(w2!, 'm-2-replay'))).toBe('skip')

    // Re-arming after a crash cleans up the stranded terminal watch cleanly.
    const rearmed = await h.service.armForItemLink(
      { uid: 'item-2', ownerBotId: 'bot-2', chatId: 'chat-2', status: 'working' },
      PR
    )
    expect(rearmed?.id).not.toBe(w2!.id)
    expect(rearmed?.enabled).toBe(true)
    expect(rearmed?.prWatch?.terminal).toBeUndefined()
  })
})
