import type { Bot } from '../../shared/bot-types'
import { botRunChatCloseAfterMs } from '../../shared/bots/bot-run-chat-close'
import { earliestRunChatDeadline, RunChatCloseTimer } from './bot-run-chat-close-timer'
import { RunChatList, type Entry, type Line } from './bot-run-chat-close-list'
import { decideRunChat, restarted, type BotRunChatCloseDeps } from './bot-run-chat-close-decision'

export type { BotRunChatCloseDeps, BotRunChatState } from './bot-run-chat-close-decision'

const FAILED_SWEEP_RETRY_MS = 60 * 60 * 1000
const MAX_FAILED_SWEEP_RETRY_MS = 24 * 60 * 60 * 1000

export class BotRunChatCloser {
  private readonly list: RunChatList
  private failedAt: number | null = null
  private failures = 0
  // A parked chat sets no timer once checked this launch: what holds it wakes it when it ends.
  private readonly checkedThisLaunch = new Set<string>()
  private readonly checking = new Set<string>()
  private readonly pendingWakes = new Set<string>()
  private readonly timer: RunChatCloseTimer
  private windows = ''
  private queue: Promise<void> = Promise.resolve()

  private targets: ReadonlySet<string>
  private readonly targetRoots = new Set<string>()

  constructor(private readonly deps: BotRunChatCloseDeps) {
    this.list = new RunChatList(deps)
    this.timer = new RunChatCloseTimer(deps.now, () => void this.sweep())
    this.targets = deps.automationChats()
    this.targets.forEach((id) => this.targetRoots.add(deps.rootOf(id)))
  }

  retirementOf(sessionId: string): Promise<'automatic' | 'other' | 'unverified'> {
    return this.deps.readAutomaticRetirement?.(sessionId) ?? Promise.resolve('unverified')
  }

  arm(bot: Bot, sessionId: string): void {
    const ms = this.closeAfterMs(bot)
    if (ms === null) {
      return
    }
    const entry: Entry = { sessionId, botId: bot.id, since: this.deps.now() }
    void this.serial(async () => {
      await this.list.save([entry])
      this.timer.earlier(entry.since + ms)
    })
  }

  /** A completed run may have survived a restart before its first countdown was saved. */
  recover(entries: readonly Pick<Entry, 'sessionId' | 'botId'>[]): void {
    if (entries.length === 0) {
      return
    }
    void this.serial(async () => {
      const byChat = await this.list.load()
      const since = this.deps.now()
      await this.list.save(
        entries.flatMap((entry) => (byChat.has(entry.sessionId) ? [] : [{ ...entry, since }]))
      )
      await this.rearmNow()
    })
  }

  reopened(bot: Bot, sessionId: string, byAgent = true): boolean {
    sessionId = this.deps.rootOf(sessionId)
    if (!this.deps.wasRunChat(sessionId)) {
      return false
    }
    if (this.closeAfterMs(bot) === null) {
      return true
    }
    const entry: Entry = {
      sessionId,
      botId: bot.id,
      since: this.deps.now(),
      parked: true,
      ...(byAgent ? { reopened: true as const } : {})
    }
    this.checkedThisLaunch.add(sessionId)
    void this.serial(() => this.list.save([entry]))
    return true
  }

  userOpened(sessionId: string): void {
    this.list.claimUserTab(this.deps.rootOf(sessionId), (op) => void this.serial(op))
  }

  userHasTab(sessionId: string): boolean {
    return this.list.userHasTab(sessionId)
  }

  /** Queue settlement may arrive before the parked entry is saved. */
  wake(sessionIds: readonly string[]): void {
    if (this.checkedThisLaunch.size === 0 && this.checking.size === 0) {
      return
    }
    const start = this.pendingWakes.size === 0
    for (const id of sessionIds) {
      const root = this.deps.rootOf(id)
      if (this.checkedThisLaunch.has(root) || this.checking.has(root)) {
        this.pendingWakes.add(root)
      }
    }
    if (start && this.pendingWakes.size > 0) {
      void this.serial(async () => {
        const roots = [...this.pendingWakes]
        this.pendingWakes.clear()
        try {
          const byChat = await this.list.load()
          await this.unpark(roots.flatMap((id) => byChat.get(id) ?? []))
        } catch (error) {
          roots.forEach((id) => this.checkedThisLaunch.delete(id))
          throw error
        }
      })
    }
  }

  automationsChanged(): void {
    const before = this.targets
    this.targets = this.deps.automationChats()
    this.targetRoots.clear()
    this.targets.forEach((id) => this.targetRoots.add(this.deps.rootOf(id)))
    this.wake([...before].filter((id) => !this.targets.has(id)))
  }

  itemsChanged(botIds: readonly string[]): void {
    void this.serial(async () => {
      const byChat = await this.list.load()
      const parked = botIds.flatMap((botId) => this.list.heldByItemsOf(botId))
      await this.unpark(parked.flatMap((id) => byChat.get(id) ?? []))
    })
  }

  forget(botId: string): void {
    void this.serial(async () => {
      const byChat = await this.list.load()
      const removed = [...byChat.values()].filter((entry) => entry.botId === botId)
      removed.forEach(({ sessionId }) => this.checkedThisLaunch.delete(sessionId))
      await this.list.save(removed.map(({ sessionId }) => ({ sessionId, removed: true as const })))
      await this.rearmNow()
    })
  }

  private async unpark(entries: readonly Entry[]): Promise<void> {
    const now = this.deps.now()
    const bots = new Map(this.deps.bots().map((bot) => [bot.id, bot]))
    const changes: Line[] = []
    try {
      for (const entry of entries) {
        const bot = entry.parked && bots.get(entry.botId)
        if (!bot) {
          continue
        }
        this.checking.add(entry.sessionId)
        const next = await decideRunChat(
          this.deps,
          this.targetRoots,
          entry,
          bot,
          now,
          this.targets,
          true
        )
        if (next?.parked) {
          this.checkedThisLaunch.add(entry.sessionId)
          if (next.parked !== entry.parked) {
            changes.push(next)
          }
          continue
        }
        this.checkedThisLaunch.delete(entry.sessionId)
        changes.push(next ?? { sessionId: entry.sessionId, removed: true })
        const ms = this.closeAfterMs(bot)
        if (next && ms !== null) {
          this.timer.earlier(next.since + ms)
        }
      }
      await this.list.save(changes)
    } finally {
      this.checking.clear()
    }
  }

  settingsChanged(): void {
    if (this.windowsKey() !== this.windows) {
      this.rearm()
    }
  }

  rearm(): void {
    void this.serial(() => this.rearmNow())
  }

  clear(): void {
    this.timer.clear()
  }

  sweep(): Promise<void> {
    return this.serial(async () => {
      try {
        await this.sweepDue()
        this.failedAt = null
        this.failures = 0
      } catch (error) {
        this.failedAt = this.deps.now()
        this.failures += 1
        console.warn('[bots] closing finished run chats failed', error)
      }
      await this.rearmNow()
    })
  }

  private serial(op: () => Promise<void>): Promise<void> {
    const next = this.queue.then(op).catch((error: unknown) => {
      console.warn('[bots] finished run chat list update failed', error)
      this.timer.set(this.deps.now() + FAILED_SWEEP_RETRY_MS)
    })
    this.queue = next
    return next
  }

  private async sweepDue(): Promise<void> {
    const now = this.deps.now()
    const path = this.deps.path()
    const byChat = await this.list.load()
    const bots = new Map(this.deps.bots().map((bot) => [bot.id, bot]))
    const due = [...byChat.values()].flatMap((entry) => {
      const bot = this.waitsForWake(entry) ? undefined : bots.get(entry.botId)
      const ms = bot ? this.closeAfterMs(bot) : null
      return bot && ms !== null && entry.since + ms <= now ? [{ entry, bot }] : []
    })
    if (due.length === 0) {
      return
    }
    await this.deps.ready()
    const automationChats = this.deps.automationChats()
    const changes: Line[] = []
    try {
      for (const { entry, bot } of due) {
        if (this.deps.path() !== path) {
          return
        }
        this.checking.add(entry.sessionId)
        // One chat whose reads fail is checked again after its window, and never holds up the others.
        const next = await decideRunChat(
          this.deps,
          this.targetRoots,
          entry,
          bot,
          now,
          automationChats
        ).catch((error: unknown) => {
          console.warn('[bots] could not check a finished run chat', error)
          return restarted(entry, this.deps.now())
        })
        if (next?.parked) {
          this.checkedThisLaunch.add(entry.sessionId)
        } else {
          this.checkedThisLaunch.delete(entry.sessionId)
        }
        changes.push(next ?? { sessionId: entry.sessionId, removed: true })
      }
      if (this.deps.path() === path) {
        await this.list.save(changes)
      }
    } finally {
      this.checking.clear()
    }
  }

  private waitsForWake(entry: Entry): boolean {
    return entry.parked !== undefined && this.checkedThisLaunch.has(entry.sessionId)
  }

  nextSweepAt(): number | undefined {
    return this.timer.at
  }

  private async rearmNow(): Promise<void> {
    this.windows = this.windowsKey()
    this.timer.set(this.nextDeadline(await this.list.load()))
  }

  private nextDeadline(byChat: ReadonlyMap<string, Entry>): number | null {
    const bots = new Map(this.deps.bots().map((bot) => [bot.id, bot]))
    const next = earliestRunChatDeadline(byChat.values(), (entry) => {
      const bot = bots.get(entry.botId)
      return bot && !this.waitsForWake(entry) ? this.closeAfterMs(bot) : null
    })
    const backoff = Math.min(
      FAILED_SWEEP_RETRY_MS * 2 ** Math.max(0, this.failures - 1),
      MAX_FAILED_SWEEP_RETRY_MS
    )
    return next !== null && this.failedAt !== null ? Math.max(next, this.failedAt + backoff) : next
  }

  private closeAfterMs(bot: Bot): number | null {
    return botRunChatCloseAfterMs(bot, this.deps.hostDefault())
  }

  private windowsKey(): string {
    return JSON.stringify([
      this.deps.hostDefault(),
      this.deps.bots().map((bot) => [bot.id, bot.runChatsCloseAfter ?? null])
    ])
  }
}
