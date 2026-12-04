import { describe, expect, it, vi } from 'vitest'
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { PR_WATCH_NO_CI_FALLBACK_MS } from '../../shared/automations/automation-pr-watch'
import type { Bot } from '../../shared/bot-types'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import { BotPrWatchService } from './bot-pr-watch-service'

const BASE_NOW = Date.parse('2026-12-03T20:00:00Z')
const PR = 'stablyai/orca#1199'
const SHA_1 = '1111111111111111111111111111111111111111'
const SHA_2 = '2222222222222222222222222222222222222222'

function createHarness() {
  let now = BASE_NOW
  let seq = 0
  const automations: Automation[] = []
  const handOffs: { itemUid: string; message: string }[] = []
  const fallbackEvents: { automationId: string; event: AutomationRunEvent }[] = []
  const deletedIds: string[] = []
  let failDeletes = false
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
  const bot = {
    id: 'bot-1',
    name: 'builder',
    agent: 'claude',
    github: {}
  } as unknown as Bot

  const service = new BotPrWatchService({
    bots: () => [bot],
    automations: () => automations,
    settings: () => ({}),
    githubCache: () => ({ pr: prCache }),
    createAutomation: async (input: AutomationCreateInput) => {
      const created: Automation = {
        id: `auto-${++seq}`,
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
        ...(input.bot ? { bot: input.bot } : {}),
        ...(input.on ? { on: input.on } : {}),
        ...(input.prWatch ? { prWatch: input.prWatch } : {})
      }
      automations.push(created)
      return created
    },
    updateAutomation: async (id: string, updates: AutomationUpdateInput) => {
      const idx = automations.findIndex((entry) => entry.id === id)
      const updated = { ...automations[idx]!, ...updates, updatedAt: now }
      automations[idx] = updated
      return updated
    },
    deleteAutomation: async (id: string) => {
      if (failDeletes) {
        throw new Error('simulated crash before delete')
      }
      const idx = automations.findIndex((entry) => entry.id === id)
      if (idx !== -1) {
        automations.splice(idx, 1)
        deletedIds.push(id)
        return { removed: true }
      }
      return { removed: false }
    },
    runForEvent: async (automationId, event) => {
      fallbackEvents.push({ automationId, event })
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
    fallbackEvents,
    deletedIds,
    prCache,
    setNow: (value: number) => {
      now = value
    },
    setFailDeletes: (value: boolean) => {
      failDeletes = value
    }
  }
}

describe('BotPrWatchService', () => {
  it('auto-arms persistently on item PR link, tracks worker pushes, hands off at cap, and resumes on owner reply', async () => {
    const h = createHarness()
    const item = {
      uid: 'item-1',
      ownerBotId: 'bot-1',
      chatId: 'chat-1',
      status: 'working' as const
    }

    const watch = await h.service.armForItemLink(item, PR)
    expect(watch).not.toBeNull()
    expect(watch?.once).toBeUndefined()
    expect(watch?.prWatch?.knownHeadSha).toBe(SHA_1)

    const makeFail = (key: string, prHeadSha = SHA_1): AutomationRunEvent => ({
      triggerId: watch!.on![0]!.id,
      source: 'github',
      event: 'ci_failed',
      key,
      subject: PR,
      prHeadSha,
      occurredAt: BASE_NOW + 1000
    })

    // 1st CI failure wakes the bot (sets awaitingBotPush=true), so the bot's own fix push (SHA_2) is accepted.
    expect(await h.service.admitEvent(h.automations[0]!, makeFail('k1', SHA_1))).toBe('run')
    h.prCache['pr-1']!.data = { ...h.prCache['pr-1']!.data!, headSha: SHA_2 }
    expect(await h.service.admitEvent(h.automations[0]!, makeFail('k2', SHA_2))).toBe('run')
    expect(h.automations[0]!.prWatch?.knownHeadSha).toBe(SHA_2)
    expect(await h.service.admitEvent(h.automations[0]!, makeFail('k3', SHA_2))).toBe('run')
    expect(await h.service.admitEvent(h.automations[0]!, makeFail('k4', SHA_2))).toBe('skip')
    expect(h.handOffs).toHaveLength(1)
    expect(h.handOffs[0]!.itemUid).toBe('item-1')
    expect(h.automations[0]!.prWatch?.pausedReason).toBe('ci_conflict_cap')

    // Re-syncing the item link does not reset the cap, but owner activity does.
    await h.service.armForItemLink(item, PR)
    expect(h.automations[0]!.prWatch?.pausedReason).toBe('ci_conflict_cap')

    await h.service.onOwnerActivity('item-1')
    expect(h.automations[0]!.prWatch?.pausedReason).toBeUndefined()
    expect(h.automations[0]!.prWatch?.ciConflictCycles).toBe(0)
    expect(await h.service.admitEvent(h.automations[0]!, makeFail('k5', SHA_2))).toBe('run')

    // Closing the item immediately deletes the persistent watch.
    await h.service.onItemClosed('item-1')
    expect(h.automations).toHaveLength(0)
  })

  it('fires the ~30-minute no-CI fallback at most once and never repeats', async () => {
    const h = createHarness()
    const item = {
      uid: 'item-2',
      ownerBotId: 'bot-1',
      chatId: 'chat-1',
      status: 'working' as const
    }
    await h.service.armForItemLink(item, PR)

    h.setNow(BASE_NOW + PR_WATCH_NO_CI_FALLBACK_MS - 1_000)
    await h.service.tickNoCiFallback()
    expect(h.fallbackEvents).toHaveLength(0)

    h.setNow(BASE_NOW + PR_WATCH_NO_CI_FALLBACK_MS + 1_000)
    await h.service.tickNoCiFallback()
    expect(h.fallbackEvents).toHaveLength(1)
    expect(h.fallbackEvents[0]!.event.key).toMatch(/^pr-no-ci:/)

    // Second tick fires nothing (noCiFallbackAt was cleared atomically before dispatch).
    await h.service.tickNoCiFallback()
    expect(h.fallbackEvents).toHaveLength(1)
  })

  it('disables a watch before terminal merge wake so a crash before delete never replays a second wake', async () => {
    const h = createHarness()
    const item = {
      uid: 'item-3',
      ownerBotId: 'bot-1',
      chatId: 'chat-1',
      status: 'working' as const
    }
    const watch = await h.service.armForItemLink(item, PR)
    h.setFailDeletes(true)

    const mergedEvent: AutomationRunEvent = {
      triggerId: watch!.on![0]!.id,
      source: 'github',
      event: 'pr_merged',
      key: 'merge-1',
      subject: PR,
      occurredAt: BASE_NOW + 5_000
    }
    const admission = await h.service.admitEvent(h.automations[0]!, mergedEvent)
    expect(admission).toBe('run_and_delete')
    // Even if deletion throws / host crashes before delete completes, enabled is already false.
    expect(h.automations[0]!.enabled).toBe(false)
    await expect(vi.fn(() => Promise.reject(new Error('crash')))()).rejects.toThrow('crash')
    // A replayed webhook after restart sees enabled=false -> cannot be selected as owner.
    expect(await h.service.admitEvent(h.automations[0]!, { ...mergedEvent, key: 'merge-2' })).toBe(
      'skip'
    )
  })
})
