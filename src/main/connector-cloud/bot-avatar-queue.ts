import { createHash } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import { botSlackIconLegacyLook } from '../../shared/bots/bot-slack-icon'
import type { BotSlackIcons } from '../bots/bot-slack-icon-store'
import { lookOf } from './bot-avatar-sent'
const MAX_CONCURRENT_SENDS = 4

export type SyncedBot = Pick<
  Bot,
  'id' | 'folderWorkspaceId' | 'avatar' | 'avatarColor' | 'avatarOutfit' | 'slack' | 'github'
>

/** Owns admission, outstanding image reads and bytes retained for retries. */
export class BotAvatarQueue {
  readonly sending = new Map<string, string>()
  readonly queued = new Map<string, SyncedBot>()
  readonly icons = new Map<string, number>()
  readonly prepared = new Map<
    string,
    { look: string; icons: number; icon: { version: string; png: string } | null }
  >()
  paused = false
  private readonly pending = new Set<Promise<void>>()
  private retryTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly options: {
      enabled: () => boolean
      send: (bot: SyncedBot) => Promise<void>
      read: BotSlackIcons['read']
      retry: () => void
    }
  ) {}

  hold(): Promise<void> {
    this.paused = true
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.queued.clear()
    return Promise.allSettled(this.pending).then(() => undefined)
  }

  resume(): void {
    this.prepared.clear()
    this.icons.clear()
    this.paused = false
  }

  pump(): void {
    if (this.paused || !this.options.enabled()) {
      this.queued.clear()
      return
    }
    for (const [id, bot] of this.queued) {
      if (this.sending.size >= MAX_CONCURRENT_SENDS) {
        return
      }
      this.queued.delete(id)
      if (bot.avatar && !this.sending.has(id)) {
        const running = this.options.send(bot)
        this.pending.add(running)
        const done = (): void => {
          this.pending.delete(running)
        }
        running.then(done, done)
      }
    }
  }

  retryLater(delayMs: number): void {
    if (!this.paused) {
      this.retryTimer ??= setTimeout(() => {
        this.retryTimer = null
        this.options.retry()
      }, delayMs)
      this.retryTimer.unref?.()
    }
  }

  prune(present: Set<string>, fromTimer: boolean): void {
    const maps = fromTimer ? [this.queued] : [this.queued, this.icons, this.prepared]
    for (const kept of maps) {
      for (const id of kept.keys()) {
        if (!present.has(id)) {
          kept.delete(id)
        }
      }
    }
  }

  async mascotIcon(bot: SyncedBot): Promise<{ version: string; png: string } | null> {
    const look = lookOf(bot)
    if (!look) {
      this.prepared.delete(bot.id)
      return null
    }
    const icons = this.icons.get(bot.id) ?? 0
    const kept = this.prepared.get(bot.id)
    if (kept?.look === look && kept.icons === icons) {
      return kept.icon
    }
    const read = await this.options.read(bot.id)
    const icon =
      read && (read.look === look || read.look === botSlackIconLegacyLook(look))
        ? {
            version: createHash('sha256').update(read.png).digest('hex').slice(0, 16),
            png: read.png.toString('base64')
          }
        : null
    this.prepared.set(bot.id, { look, icons, icon })
    return icon
  }
}
