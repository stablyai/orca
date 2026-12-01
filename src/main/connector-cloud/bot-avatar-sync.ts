import { type BotLookupIndex, createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import type { ConnectorBack } from './connector-reach'
import { lookOf, pictureKey } from './bot-avatar-sent'
import type { SyncedBot } from './bot-avatar-queue'
import { BotAvatarDelivery, type BotAvatarDependencies } from './bot-avatar-delivery'

// A failed send tries again after this, unless a bot write retries it first.
const RETRY_MS = 60_000

export class BotAvatarSync {
  private readonly lookup: BotLookupIndex<SyncedBot>
  private readonly delivery: BotAvatarDelivery
  constructor(private readonly deps: BotAvatarDependencies) {
    this.lookup = createBotLookupIndex(() => this.deps.bots.list())
    this.delivery = new BotAvatarDelivery(deps, {
      pass: (fromTimer) => this.pass(fromTimer),
      resend: (botId) => this.resend(botId)
    })
  }

  /** Includes reads before network admission, then the receipt writer without quit's 2s cutoff. */
  holdForProfileSwitch(): { settled: Promise<void>; resume: () => void } {
    const settled = this.delivery.queue.hold().then(() => this.delivery.shown.settled())
    return {
      settled,
      resume: () => {
        this.delivery.queue.resume()
        for (const id of this.delivery.sent.keys()) {
          this.delivery.sent.delete(id)
        }
        this.delivery.refused.clear()
        this.delivery.owed.clear()
        this.delivery.changedWhileSending.clear()
        this.changed()
      }
    }
  }

  /** After any bot write, and once at start for changes made while signed out or offline. */
  changed(): void {
    if (this.delivery.queue.paused) {
      return
    }
    // A write may be what registers a refused bot with the cloud: everything is tried again.
    this.delivery.writes++
    this.delivery.refused.clear()
    this.delivery.owed.clear()
    this.delivery.shown.stepped()
    this.pass()
  }

  /** Owed drawings go again; a fresh step (a sign-in, an outage ending) also renews sends on their way. */
  retryOwed(why: ConnectorBack): void {
    if (this.delivery.queue.paused) {
      return
    }
    if (why === 'answered') {
      this.delivery.shown.answered()
    } else {
      this.delivery.shown.stepped()
    }
    this.delivery.writes += why === 'signedIn' ? 1 : 0
    this.delivery.recoveries += why === 'recovered' ? 1 : 0
    for (const botId of this.delivery.owed.take(why)) {
      this.delivery.sent.delete(botId)
      // One in flight read no icon or an older one: it is sent again once it lands.
      if (!this.delivery.queue.sending.has(botId)) {
        this.resend(botId)
      }
    }
    // Another account may have signed in: its connector gets each picture it hasn't taken.
    if (why === 'signedIn') {
      this.pass()
    }
  }

  /** A window drew the bot's icon for its look: what was sent without it goes again. */
  iconStored(botId: string): void {
    if (this.delivery.queue.paused) {
      return
    }
    this.delivery.queue.icons.set(botId, (this.delivery.queue.icons.get(botId) ?? 0) + 1)
    // A real step: a record whose save failed goes again too.
    this.delivery.shown.stepped()
    this.delivery.owed.delete(botId)
    this.delivery.sent.delete(botId)
    if (!this.delivery.queue.sending.has(botId)) {
      this.resend(botId)
    }
  }

  // Only this bot is queued again: one stored icon never rereads the whole roster's pictures.
  private resend(botId: string): void {
    if (this.delivery.queue.paused || !this.deps.bots.enabled()) {
      return
    }
    const bot = this.lookup.byId(botId)
    if (bot && (bot.slack || bot.github) && bot.avatar) {
      this.delivery.queue.queued.set(bot.id, bot)
      this.delivery.queue.pump()
    }
  }

  // From the retry timer, a drawn icon the cloud failed to take is left for the next real step (a bot
  // write, bots turned on, a new drawing, a restart): an outage never resends its bytes every minute.
  private pass(fromTimer = false): void {
    if (this.delivery.queue.paused) {
      return
    }
    // With bots off it waits, unsent, for the next pass (the next bot write) instead of a timer.
    if (!this.deps.bots.enabled()) {
      // Nothing is sent or scheduled while bots are off: turning them on runs a pass that reads every
      // picture again, so neither the queue nor the icon bytes kept for retries are kept.
      this.delivery.queue.prepared.clear()
      // Turning bots on (the setting or the team) runs a pass that queues them again.
      this.delivery.queue.queued.clear()
      return
    }
    let waiting = false
    const present = new Set<string>()
    // Signed out, nothing goes again: nothing would be taken, and the next sign-in passes again.
    const account = this.delivery.sent.account()
    for (const bot of this.deps.bots.list()) {
      present.add(bot.id)
      // A bot that no longer needs its drawn icon (unlinked, or another kind of picture) lets its bytes go;
      // only a bot write changes that, so the retry timer's passes skip it.
      if (!fromTimer && (!(bot.slack || bot.github) || !bot.avatar || !lookOf(bot))) {
        this.delivery.queue.prepared.delete(bot.id)
      }
      if (
        !(bot.slack || bot.github) ||
        !bot.avatar ||
        (fromTimer && this.delivery.owed.has(bot.id))
      ) {
        this.delivery.queue.queued.delete(bot.id)
        continue
      }
      const flying = this.delivery.queue.sending.get(bot.id)
      if (flying !== undefined) {
        // Only a picture other than the one in flight needs a look once it lands.
        if (flying !== pictureKey(bot)) {
          this.delivery.changedWhileSending.add(bot.id)
        }
        continue
      }
      if (this.delivery.sent.took(bot.id, pictureKey(bot), account)) {
        this.delivery.queue.queued.delete(bot.id)
        continue
      }
      const refused = this.delivery.refused.get(bot.id)
      if (refused?.avatar === pictureKey(bot) && Date.now() < refused.until) {
        waiting = true
        continue
      }
      this.delivery.queue.queued.set(bot.id, bot)
    }
    this.delivery.queue.prune(present, fromTimer)
    // A deleted bot keeps nothing here. Only a bot write deletes one, so the retry timer's passes skip this.
    if (!fromTimer) {
      for (const kept of [this.delivery.owed, this.delivery.sent, this.delivery.refused]) {
        for (const id of kept.keys()) {
          if (!present.has(id)) {
            kept.delete(id)
          }
        }
      }
    }
    if (waiting) {
      this.delivery.queue.retryLater(RETRY_MS)
    }
    this.delivery.queue.pump()
  }
}
