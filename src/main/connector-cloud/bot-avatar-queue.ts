// A bot's picture becomes its Slack app's icon, and the picture the cloud's own pages show (GitHub's
// choose page): the cloud gets the picture of each bot with a Slack app or a GitHub link whenever it
// differs from the one last sent, and sets the icon itself. A mascot goes as the PNG a window drew of
// its look (today's art, with its tile color and outfit or neither). Until one is drawn it goes as the
// mascot id, unless the cloud already took a drawing: that one stays, since the id shows older art.
import { createHash } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import { botSlackIconLegacyLook } from '../../shared/bots/bot-slack-icon'
import type { BotSlackIcons } from '../bots/bot-slack-icon-store'
import { lookOf } from './bot-avatar-sent'
// Sends in flight at once, so a large roster never fans out into one request per bot.
const MAX_CONCURRENT_SENDS = 4

export type SyncedBot = Pick<
  Bot,
  'id' | 'folderWorkspaceId' | 'avatar' | 'avatarColor' | 'avatarOutfit' | 'slack' | 'github'
>

/** Owns admission, outstanding image reads and bytes retained for retries. */
export class BotAvatarQueue {
  // One send per bot at a time, so an older picture never lands after a newer one; the picture in flight.
  readonly sending = new Map<string, string>()
  // Bots waiting for a send slot, each as last seen.
  readonly queued = new Map<string, SyncedBot>()
  // Per bot, drawn icons kept so far, so a send that read none before one was kept is sent again.
  readonly icons = new Map<string, number>()
  // Per bot, its drawn icon while a send of it is out (or none, until one is kept), by look and icon count.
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

  // A bot deleted while it waited for a slot is not sent.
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

  // The drawn icon for the mascot's look now, named by its bytes as an upload is; null sends the mascot
  // id. Kept per bot while its send is out; a missing one is kept until its look or icon changes.
  async mascotIcon(bot: SyncedBot): Promise<{ version: string; png: string } | null> {
    const look = lookOf(bot)
    if (!look) {
      // Kept only for a retry: once taken, its bytes are let go.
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
    // A missing one is kept as missing too: an icon stored for it bumps the count, so it is read again then.
    this.prepared.set(bot.id, { look, icons, icon })
    return icon
  }
}
