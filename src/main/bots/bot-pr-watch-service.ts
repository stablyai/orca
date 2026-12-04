import { randomUUID } from 'node:crypto'
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../shared/automations/automation-definition'
import {
  EVENT_ONLY_SCHEDULE,
  type AutomationRunEvent
} from '../../shared/automation-event-triggers'
import {
  PERSISTENT_PR_WATCH_EVENTS,
  createInitialPrWatch,
  normalizePrWatchSubject,
  watchedPrSubject,
  type AutomationPrWatch
} from '../../shared/automations/automation-pr-watch'
import type { Bot } from '../../shared/bot-types'
import { botItemPrUrl, isOpenBotItemStatus } from '../../shared/bots/bot-items'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import type { BotItemRecord } from './bot-items-schema'
import {
  evaluateBotPrWatchEvent,
  resolveBotPrWatchOwner,
  type BotPrWatchSettings
} from './bot-pr-watch-policy'

type PrCache = Readonly<Record<string, { data: PRInfo | null; fetchedAt: number }>>
const TERMINATED_PR_TTL_MS = 5 * 60 * 1000

export type BotPrWatchServiceDeps = {
  bots: () => readonly Bot[]
  automations: () => readonly Automation[]
  settings: () => BotPrWatchSettings
  githubCache: () => { pr: PrCache }
  createAutomation: (input: AutomationCreateInput) => Promise<Automation>
  updateAutomation: (id: string, updates: AutomationUpdateInput) => Promise<Automation>
  deleteAutomation: (id: string) => Promise<{ removed: boolean }>
  handOffItem: (itemUid: string, message: string) => Promise<void>
  inAutomationLane: <T>(automationId: string, operation: () => Promise<T>) => Promise<T>
  now?: () => number
}

export class BotPrWatchService {
  private readonly now: () => number
  private readonly arming = new Map<string, Promise<Automation | null>>()
  private readonly terminatedPrs = new Map<string, number>()

  constructor(private readonly deps: BotPrWatchServiceDeps) {
    this.now = deps.now ?? Date.now
  }

  private cachedPr(pr: string): PRInfo | null {
    const url = botItemPrUrl(pr)?.toLowerCase()
    if (!url) {
      return null
    }
    for (const e of Object.values(this.deps.githubCache().pr)) {
      if (e.data?.url.toLowerCase() === url) {
        return e.data
      }
    }
    return null
  }

  private del = (id: string) => this.deps.deleteAutomation(id).catch(() => undefined)
  private save = (id: string, prWatch: AutomationPrWatch, enabled?: boolean) =>
    this.deps.updateAutomation(id, enabled === undefined ? { prWatch } : { enabled, prWatch })

  async armForItemLink(
    item: Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'chatId' | 'status'> & {
      lastEventId?: number
    },
    prRef: string
  ): Promise<Automation | null> {
    const pr = isOpenBotItemStatus(item.status) ? normalizePrWatchSubject(prRef) : null
    const bot = pr ? this.deps.bots().find((e) => e.id === item.ownerBotId) : undefined
    if (!pr || !bot?.github) {
      return null
    }
    const existing = this.deps
      .automations()
      .find((e) => e.bot?.botId === bot.id && watchedPrSubject(e) === pr)
    if (existing && !existing.prWatch?.terminal) {
      return existing
    }
    const key = `${bot.id}:${pr}`
    const inflight = this.arming.get(key)
    if (inflight) {
      return await inflight
    }
    const run = async (): Promise<Automation | null> => {
      if (existing?.prWatch?.terminal) {
        await this.del(existing.id)
      }
      const cached = this.cachedPr(pr)
      if (cached?.state === 'merged' || cached?.state === 'closed') {
        return null
      }
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      const on = PERSISTENT_PR_WATCH_EVENTS.map((event) => ({
        id: `prw-${event}-${randomUUID().slice(0, 8)}`,
        source: 'github' as const,
        event,
        subject: pr
      }))
      const chat = { sessionId: item.chatId, homeIfGone: true as const }
      const prWatch = createInitialPrWatch({
        pr,
        now: this.now(),
        itemUid: item.uid,
        knownHeadSha: cached?.headSha,
        lastOwnerEventId: item.lastEventId
      })
      return await this.deps.createAutomation({
        creationKey: `bot-pr-watch:${key}`,
        name: `PR ${pr}`,
        prompt: `Pull request ${pr}: read the latest GitHub state, checks, reviews, and mergeability fresh with gh, then take the next step needed.`,
        agentId: bot.agent,
        projectId: '',
        workspaceMode: 'existing',
        reuseSession: false,
        timezone: tz,
        ...EVENT_ONLY_SCHEDULE,
        enabled: true,
        bot: { botId: bot.id, runsIn: 'chat', chat, resultsTo: 'chat' },
        on,
        prWatch
      })
    }
    const task = run().finally(() => this.arming.delete(key))
    this.arming.set(key, task)
    return await task
  }

  async onItemClosed(itemUid: string, ids?: readonly string[]): Promise<void> {
    const list =
      ids ??
      this.deps
        .automations()
        .filter((e) => e.prWatch?.itemUid === itemUid)
        .map((e) => e.id)
    for (const id of list) {
      await this.del(id)
    }
  }

  async onOwnerActivity(
    itemUid: string,
    ownerEventId?: number,
    ids?: readonly string[]
  ): Promise<void> {
    const now = this.now()
    const list =
      ids ??
      this.deps
        .automations()
        .filter((e) => e.prWatch?.itemUid === itemUid && !e.prWatch.terminal)
        .map((e) => e.id)
    for (const id of list) {
      await this.deps.inAutomationLane(id, async () => {
        const cur = this.deps.automations().find((a) => a.id === id)?.prWatch
        if (!cur || cur.terminal) {
          return
        }
        const sha = this.cachedPr(cur.pr)?.headSha
        const next: AutomationPrWatch = {
          ...cur,
          ciConflictCycles: 0,
          commentOnlyWakes: 0,
          lastHumanActivityAt: now,
          awaitingBotPush: undefined,
          pausedReason: undefined,
          ...(ownerEventId !== undefined ? { lastOwnerEventId: ownerEventId } : {}),
          ...(sha ? { knownHeadSha: sha } : {})
        }
        await this.save(id, next, true)
      })
    }
  }

  /** Serialized inside the automation lane before creating a run. */
  async admitEvent(
    automation: Automation,
    event: AutomationRunEvent
  ): Promise<'run' | 'run_and_delete' | 'skip'> {
    const pr = watchedPrSubject(automation)
    if (!pr || !automation.bot || event.source !== 'github') {
      return 'run'
    }
    const now = this.now()
    const isTerminal = event.event === 'pr_merged' || event.event === 'pr_closed'
    if (isTerminal && now - (this.terminatedPrs.get(pr) ?? -Infinity) <= TERMINATED_PR_TTL_MS) {
      await this.del(automation.id)
      return 'skip'
    }
    const all = this.deps.automations()
    const cached = this.cachedPr(pr)
    const decision = evaluateBotPrWatchEvent({
      automation,
      event,
      prHeadSha: cached?.headSha ?? null,
      prIsDraft: cached ? cached.state === 'draft' : null,
      settings: this.deps.settings(),
      isSingleOwner: resolveBotPrWatchOwner(all, pr) === automation.id,
      now
    })
    if (decision.kind === 'drop') {
      if (decision.deleteWatch) {
        await this.del(automation.id)
      } else if (decision.nextWatch) {
        await this.save(automation.id, decision.nextWatch).catch(() => undefined)
      }
      return 'skip'
    }
    if (decision.kind === 'pause') {
      // Disable paused watches so rollback and cloud delivery both stop until owner resumes.
      await this.save(automation.id, decision.nextWatch, false)
      if (decision.nextWatch.itemUid) {
        await this.deps
          .handOffItem(decision.nextWatch.itemUid, decision.handOffMessage)
          .catch(() => undefined)
      }
      return 'skip'
    }
    if (!decision.deleteAfterRun) {
      await this.save(automation.id, decision.nextWatch)
      return 'run'
    }
    for (const [k, ts] of this.terminatedPrs) {
      if (now - ts > TERMINATED_PR_TTL_MS) {
        this.terminatedPrs.delete(k)
      }
    }
    this.terminatedPrs.set(pr, now)
    for (const s of all) {
      if (s.id !== automation.id && s.prWatch && watchedPrSubject(s) === pr) {
        await this.del(s.id)
      }
    }
    await this.save(automation.id, { ...decision.nextWatch, terminal: true }, false)
    return 'run_and_delete'
  }
}
