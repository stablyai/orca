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
import {
  prUpdatesWakesAgents,
  type PrUpdatesSettings
} from '../../shared/native-chat/settings/pr-updates-settings'
import type { BotItemRecord } from './bot-items-schema'
import { evaluateBotPrWatchEvent, resolveBotPrWatchOwner } from './bot-pr-watch-policy'

type PrCache = Readonly<Record<string, { data: PRInfo | null; fetchedAt: number }>>

export type BotPrWatchServiceDeps = {
  bots: () => readonly Bot[]
  automations: () => readonly Automation[]
  settings: () => {
    readonly nativeChatCiResultLines?: unknown
    readonly nativeChatPrUpdates?: PrUpdatesSettings
    readonly prBotAuthorOverrides?: readonly string[]
  }
  githubCache: () => { pr: PrCache }
  createAutomation: (input: AutomationCreateInput) => Promise<Automation>
  updateAutomation: (id: string, updates: AutomationUpdateInput) => Promise<Automation>
  deleteAutomation: (id: string) => Promise<{ removed: boolean }>
  runForEvent: (automationId: string, event: AutomationRunEvent) => Promise<unknown>
  handOffItem: (itemUid: string, message: string) => Promise<void>
  inAutomationLane: <T>(automationId: string, operation: () => Promise<T>) => Promise<T>
  now?: () => number
}

const isClosedPr = (info: PRInfo | null): boolean =>
  info?.state === 'merged' || info?.state === 'closed'

export class BotPrWatchService {
  private readonly now: () => number

  constructor(private readonly deps: BotPrWatchServiceDeps) {
    this.now = deps.now ?? Date.now
  }

  private cachedPr(pr: string): PRInfo | null {
    const url = botItemPrUrl(pr)?.toLowerCase()
    const entries = url ? Object.values(this.deps.githubCache().pr) : []
    return entries.find((e) => e.data?.url.toLowerCase() === url)?.data ?? null
  }

  private saveWatch(id: string, prWatch: AutomationPrWatch, extra?: AutomationUpdateInput) {
    return this.deps.updateAutomation(id, { ...extra, prWatch })
  }

  async armForItemLink(
    item: Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'chatId' | 'status'>,
    prRef: string
  ): Promise<Automation | null> {
    const pr = isOpenBotItemStatus(item.status) ? normalizePrWatchSubject(prRef) : null
    const bot = pr ? this.deps.bots().find((e) => e.id === item.ownerBotId) : undefined
    const cached = pr ? this.cachedPr(pr) : null
    if (!pr || !bot?.github || isClosedPr(cached)) {
      return null
    }
    const existing = this.deps
      .automations()
      .find((e) => e.bot?.botId === bot.id && watchedPrSubject(e) === pr)
    if (existing) {
      return existing
    }
    const on = PERSISTENT_PR_WATCH_EVENTS.map((event) => ({
      id: `prw-${event}-${randomUUID().slice(0, 8)}`,
      source: 'github' as const,
      event,
      subject: pr
    }))
    return await this.deps.createAutomation({
      name: `PR ${pr}`,
      prompt: `Pull request ${pr}: read the latest GitHub state, checks, reviews, and mergeability fresh with gh, then take the next step needed.`,
      agentId: bot.agent,
      projectId: '',
      workspaceMode: 'existing',
      reuseSession: false,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      ...EVENT_ONLY_SCHEDULE,
      enabled: true,
      bot: {
        botId: bot.id,
        runsIn: 'chat',
        chat: { sessionId: item.chatId, homeIfGone: true },
        resultsTo: 'chat'
      },
      on,
      prWatch: createInitialPrWatch({
        pr,
        now: this.now(),
        itemUid: item.uid,
        ...(cached?.headSha ? { knownHeadSha: cached.headSha } : {})
      })
    })
  }

  async onItemClosed(itemUid: string): Promise<void> {
    for (const w of this.deps.automations().filter((e) => e.prWatch?.itemUid === itemUid)) {
      await this.deps.deleteAutomation(w.id).catch(() => undefined)
    }
  }

  async onOwnerActivity(itemUid: string): Promise<void> {
    const now = this.now()
    for (const entry of this.deps
      .automations()
      .filter((e) => e.prWatch?.itemUid === itemUid && e.enabled)) {
      await this.deps.inAutomationLane(entry.id, async () => {
        const cur = this.deps.automations().find((a) => a.id === entry.id)?.prWatch
        if (!cur) {
          return
        }
        const sha = this.cachedPr(cur.pr)?.headSha
        await this.saveWatch(entry.id, {
          ...cur,
          ciConflictCycles: 0,
          commentOnlyWakes: 0,
          lastHumanActivityAt: now,
          awaitingBotPush: undefined,
          pausedReason: undefined,
          ...(sha ? { knownHeadSha: sha } : {})
        })
      })
    }
  }

  /** Serialized inside the automation lane before creating a run. */
  async admitEvent(
    automation: Automation,
    event: AutomationRunEvent
  ): Promise<'run' | 'run_and_delete' | 'skip'> {
    const pr = watchedPrSubject(automation)
    if (!pr || !automation.bot || event.source !== 'github' || event.key.startsWith('pr-no-ci:')) {
      return 'run'
    }
    const cached = this.cachedPr(pr)
    const decision = evaluateBotPrWatchEvent({
      automation,
      event,
      prHeadSha: cached?.headSha ?? null,
      prIsDraft: cached ? cached.state === 'draft' : null,
      settings: this.deps.settings(),
      isSingleOwner: resolveBotPrWatchOwner(this.deps.automations(), pr) === automation.id,
      now: this.now()
    })
    if (decision.kind === 'drop') {
      const op = decision.deleteWatch
        ? this.deps.deleteAutomation(automation.id)
        : decision.nextWatch
          ? this.saveWatch(automation.id, decision.nextWatch)
          : null
      await op?.catch(() => undefined)
      return 'skip'
    }
    if (decision.kind === 'pause') {
      await this.saveWatch(automation.id, decision.nextWatch)
      if (decision.nextWatch.itemUid) {
        await this.deps
          .handOffItem(decision.nextWatch.itemUid, decision.handOffMessage)
          .catch(() => undefined)
      }
      return 'skip'
    }
    await this.saveWatch(
      automation.id,
      decision.nextWatch,
      decision.deleteAfterRun ? { enabled: false } : undefined
    )
    return decision.deleteAfterRun ? 'run_and_delete' : 'run'
  }

  /** Fires one non-repeating ~30m fallback wake when a watched PR's repo has zero CI reporting. */
  async tickNoCiFallback(): Promise<void> {
    const now = this.now()
    const wakes = prUpdatesWakesAgents(this.deps.settings())
    const all = this.deps.automations()
    for (const entry of all) {
      const watch = entry.prWatch
      const fallbackAt = watch?.noCiFallbackAt
      if (
        !watch ||
        !entry.bot ||
        !entry.enabled ||
        watch.pausedReason ||
        !fallbackAt ||
        fallbackAt > now
      ) {
        continue
      }
      const cached = this.cachedPr(watch.pr)
      if (isClosedPr(cached)) {
        await this.deps.deleteAutomation(entry.id).catch(() => undefined)
        continue
      }
      const triggerId = entry.on?.[0]?.id
      if (
        !triggerId ||
        !wakes ||
        (!watch.explicit && cached?.state === 'draft') ||
        resolveBotPrWatchOwner(all, watch.pr) !== entry.id
      ) {
        continue
      }
      const cleared = await this.deps.inAutomationLane(entry.id, async () => {
        const cur = this.deps.automations().find((a) => a.id === entry.id)?.prWatch
        if (cur?.noCiFallbackAt !== fallbackAt) {
          return false
        }
        await this.saveWatch(entry.id, { ...cur, noCiFallbackAt: undefined })
        return true
      })
      if (cleared) {
        await this.deps
          .runForEvent(entry.id, {
            triggerId,
            source: 'github',
            event: 'ci_finished',
            key: `pr-no-ci:${watch.pr}:${fallbackAt}`,
            subject: watch.pr,
            occurredAt: now,
            text: `No CI checks reported on ${watch.pr} within 30 minutes of the last push.`
          })
          .catch(() => undefined)
      }
    }
  }
}
