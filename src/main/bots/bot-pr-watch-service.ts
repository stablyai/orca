import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type * as Def from '../../shared/automations/automation-definition'
import {
  EVENT_ONLY_SCHEDULE,
  type AutomationRunEvent
} from '../../shared/automation-event-triggers'
import * as PrWatch from '../../shared/automations/automation-pr-watch'
import type { Bot } from '../../shared/bot-types'
import { botItemPrUrl, isOpenBotItemStatus } from '../../shared/bots/bot-items'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import type { BotItemRecord } from './bot-items-schema'
import { urlIndex } from './bot-items-link-join'
import {
  evaluateBotPrWatchEvent,
  resolveBotPrWatchOwner,
  type BotPrWatchSettings
} from './bot-pr-watch-policy'

type PrCache = Readonly<Record<string, { data: PRInfo | null; fetchedAt: number }>>
const TERMINATED_TTL_MS = 5 * 60 * 1000
const prsByLowerUrl = urlIndex<PRInfo>((u) => u.toLowerCase())

export type BotPrWatchAdmission = {
  action: 'run' | 'run_and_delete' | 'skip'
  automation?: Def.Automation
}
export type BotPrWatchServiceDeps = {
  bots: () => readonly Bot[]
  automations: () => readonly Def.Automation[]
  settings: () => BotPrWatchSettings
  githubCache: () => { pr: PrCache }
  fetchPrDraft?: (pr: string) => Promise<boolean | null>
  createAutomation: (input: Def.AutomationCreateInput) => Promise<Def.Automation>
  updateAutomation: (id: string, updates: Def.AutomationUpdateInput) => Promise<Def.Automation>
  deleteAutomation: (id: string) => Promise<{ removed: boolean }>
  handOffItem: (itemUid: string, message: string) => Promise<void>
  inAutomationLane: <T>(automationId: string, operation: () => Promise<T>) => Promise<T>
  now?: () => number
}

const lookupPr = (cache: PrCache, pr: string): PRInfo | null => {
  const url = botItemPrUrl(pr)?.toLowerCase()
  return url ? (prsByLowerUrl(cache).get(url)?.data ?? null) : null
}

export class BotPrWatchService {
  private readonly now: () => number
  private readonly arming = new Map<string, Promise<Def.Automation | null>>()
  private readonly terminated = new Map<string, number>()
  constructor(private readonly deps: BotPrWatchServiceDeps) {
    this.now = deps.now ?? Date.now
  }
  private del = (id: string) => this.deps.deleteAutomation(id).catch(() => undefined)
  private save = (id: string, prWatch: PrWatch.AutomationPrWatch, enabled?: boolean) =>
    this.deps.updateAutomation(id, enabled === undefined ? { prWatch } : { enabled, prWatch })
  private itemIds = (uid: string, live = false) =>
    this.deps
      .automations()
      .filter((e) => e.prWatch?.itemUid === uid && (!live || !e.prWatch.terminal))
      .map((e) => e.id)
  async armForItemLink(
    item: Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'chatId' | 'status'> & {
      lastEventId?: number
    },
    prRef: string
  ): Promise<Def.Automation | null> {
    const pr = isOpenBotItemStatus(item.status) ? PrWatch.normalizePrWatchSubject(prRef) : null
    const bot = pr ? this.deps.bots().find((e) => e.id === item.ownerBotId) : undefined
    if (!pr || !bot?.github) {
      return null
    }
    const existing = this.deps
      .automations()
      .find((e) => e.bot?.botId === bot.id && PrWatch.watchedPrSubject(e) === pr)
    if (existing && !existing.prWatch?.terminal) {
      return existing
    }
    const key = `${bot.id}:${pr}`
    const task =
      this.arming.get(key) ??
      (async () => {
        if (existing?.prWatch?.terminal) {
          await this.del(existing.id)
        }
        const cached = lookupPr(this.deps.githubCache().pr, pr)
        if (cached?.state === 'merged' || cached?.state === 'closed') {
          return null
        }
        const on = PrWatch.PERSISTENT_PR_WATCH_EVENTS.map((event) => ({
          id: `prw-${event}-${randomUUID().slice(0, 8)}`,
          source: 'github' as const,
          event,
          subject: pr
        }))
        const prWatch = PrWatch.createInitialPrWatch({
          pr,
          now: this.now(),
          active: true,
          itemUid: item.uid,
          knownHeadSha: cached?.headSha ?? undefined,
          prDraft: cached ? cached.state === 'draft' : undefined,
          lastOwnerEventId: item.lastEventId
        })
        // Persist enabled: false + prWatch.active: true so older builds never run unguarded on rollback.
        return await this.deps.createAutomation({
          creationKey: `bot-pr-watch:${key}`,
          name: `PR ${pr}`,
          prompt: `Pull request ${pr}: read the latest GitHub state, checks, reviews, and mergeability fresh with gh, then take the next step needed.`,
          agentId: bot.agent,
          projectId: '',
          workspaceMode: 'existing',
          reuseSession: false,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          ...EVENT_ONLY_SCHEDULE,
          enabled: false,
          bot: {
            botId: bot.id,
            runsIn: 'chat',
            chat: { sessionId: item.chatId, homeIfGone: true },
            resultsTo: 'chat'
          },
          on,
          prWatch
        })
      })().finally(() => this.arming.delete(key))
    this.arming.set(key, task)
    return await task
  }
  async onItemClosed(itemUid: string, ids = this.itemIds(itemUid)): Promise<void> {
    await Promise.all(ids.map((id) => this.del(id)))
  }
  async onOwnerActivity(
    itemUid: string,
    ownerEventId?: number,
    ids = this.itemIds(itemUid, true)
  ): Promise<void> {
    const now = this.now()
    for (const id of ids) {
      await this.deps.inAutomationLane(id, async () => {
        const entry = this.deps.automations().find((a) => a.id === id)
        const cur = entry?.prWatch
        const inactive =
          !entry?.enabled && !PrWatch.isActiveManagedPrWatch(entry ?? {}) && !cur?.pausedReason
        if (!entry || !cur || cur.terminal || inactive) {
          return
        }
        const sha = lookupPr(this.deps.githubCache().pr, cur.pr)?.headSha
        const next: PrWatch.AutomationPrWatch = {
          ...cur,
          ...(!cur.explicit ? { active: true as const } : {}),
          ciConflictCycles: 0,
          commentOnlyWakes: 0,
          lastHumanActivityAt: now,
          awaitingBotPush: undefined,
          pausedReason: undefined,
          ...(ownerEventId !== undefined ? { lastOwnerEventId: ownerEventId } : {}),
          ...(sha ? { knownHeadSha: sha } : {})
        }
        await this.save(id, next, cur.explicit && cur.pausedReason ? true : undefined)
      })
    }
  }

  /** Serialized inside the automation lane before creating a run. */
  async admitEvent(auto: Def.Automation, event: AutomationRunEvent): Promise<BotPrWatchAdmission> {
    if (!auto.bot || event.source !== 'github') {
      return { action: 'run' }
    }
    if (auto.once) {
      const pr = PrWatch.watchedPrSubject(auto, true)
      const ok = !pr || resolveBotPrWatchOwner(this.deps.automations(), pr) === auto.id
      return { action: ok ? 'run' : 'skip' }
    }
    const pr = PrWatch.watchedPrSubject(auto)
    if (!pr) {
      return { action: 'run' }
    }
    const now = this.now()
    const isTerm = event.event === 'pr_merged' || event.event === 'pr_closed'
    if (isTerm && now - (this.terminated.get(pr) ?? -Infinity) <= TERMINATED_TTL_MS) {
      await this.del(auto.id)
      return { action: 'skip' }
    }
    const all = this.deps.automations()
    const cached = lookupPr(this.deps.githubCache().pr, pr)
    let prIsDraft: boolean | null = cached
      ? cached.state === 'draft'
      : (auto.prWatch?.prDraft ?? null)
    const needDraft =
      !isTerm && event.event !== 'pr_ready' && !auto.prWatch?.explicit && prIsDraft === null
    if (needDraft && this.deps.fetchPrDraft) {
      prIsDraft = await this.deps.fetchPrDraft(pr).catch(() => null)
    }
    const d = evaluateBotPrWatchEvent({
      automation: auto,
      event,
      prHeadSha: cached?.headSha ?? null,
      prIsDraft,
      settings: this.deps.settings(),
      isSingleOwner: resolveBotPrWatchOwner(all, pr) === auto.id,
      now
    })
    if (d.kind === 'drop') {
      if (d.deleteWatch) {
        await this.del(auto.id)
      } else if (d.nextWatch && !isDeepStrictEqual(auto.prWatch, d.nextWatch)) {
        await this.save(auto.id, d.nextWatch).catch(() => undefined)
      }
      return { action: 'skip' }
    }
    if (d.kind === 'pause') {
      await this.save(auto.id, d.nextWatch, false)
      if (d.nextWatch.itemUid) {
        await this.deps.handOffItem(d.nextWatch.itemUid, d.handOffMessage).catch(() => undefined)
      }
      return { action: 'skip' }
    }
    if (!d.deleteAfterRun) {
      const same = isDeepStrictEqual(auto.prWatch, d.nextWatch)
      return same
        ? { action: 'run' }
        : { action: 'run', automation: await this.save(auto.id, d.nextWatch) }
    }
    this.terminated.forEach((ts, k) =>
      now - ts > TERMINATED_TTL_MS ? this.terminated.delete(k) : undefined
    )
    this.terminated.set(pr, now)
    const siblings = all.filter(
      (s) => s.id !== auto.id && s.prWatch && PrWatch.watchedPrSubject(s) === pr
    )
    await Promise.all(siblings.map((s) => this.del(s.id)))
    return {
      action: 'run_and_delete',
      automation: await this.save(
        auto.id,
        { ...d.nextWatch, active: undefined, terminal: true },
        false
      )
    }
  }
}
