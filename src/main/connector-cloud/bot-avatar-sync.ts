// Send each bot's current picture. Until its new look is drawn, preserve an acknowledged drawing
// rather than replacing it with the mascot's older built-in art.
import { parseBotAvatar } from '../../shared/bot-avatar'
import { type BotLookupIndex, createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import type { ConnectorBotAvatarRequest } from '../../shared/connector-bot-slack-contract'
import type { BotController } from '../bots/bot-controller'
import type { BotSlackIcons } from '../bots/bot-slack-icon-store'
import type { BotSlackIconShownRecords } from '../bots/bot-slack-icon-shown'
import { BotAvatarOwed } from './bot-avatar-owed'
import {
  connectorStopNeedsSignIn,
  SIGNED_OUT,
  type ConnectorResult
} from './connector-cloud-request'
import { BotAvatarSent, lookOf, pictureKey } from './bot-avatar-sent'
import { BotAvatarQueue, type SyncedBot } from './bot-avatar-queue'
import type { ConnectorBack } from './connector-reach'
import { botsCloudClient } from './bots-cloud-client'
import type { ConnectorCloud } from './connector-cloud'

const RETRY_MS = 60_000
const MAX_REFUSED_WAIT_MS = 30 * 60_000

export class BotAvatarSync {
  private readonly sent = new BotAvatarSent(() => this.deps.cloud()?.knownAccount())
  private readonly refused = new Map<string, { avatar: string; waitMs: number; until: number }>()
  private readonly changedWhileSending = new Set<string>()
  private writes = 0
  private recoveries = 0
  private readonly owed = new BotAvatarOwed()
  private readonly shown: BotSlackIconShownRecords
  private readonly lookup: BotLookupIndex<SyncedBot>
  private readonly queue: BotAvatarQueue

  constructor(
    private readonly deps: {
      bots: Pick<BotController, 'enabled' | 'readAvatarImage'> & {
        list: () => SyncedBot[]
        slackIcons: Pick<BotSlackIcons, 'read' | 'shownRecords'>
      }
      cloud: () => (Pick<ConnectorCloud, 'call'> & Pick<ConnectorCloud, 'knownAccount'>) | null
    }
  ) {
    this.lookup = createBotLookupIndex(() => this.deps.bots.list())
    this.shown = deps.bots.slackIcons.shownRecords
    this.queue = new BotAvatarQueue({
      enabled: () => this.deps.bots.enabled(),
      read: (id) => this.deps.bots.slackIcons.read(id),
      retry: () => this.pass(true),
      send: (bot) => {
        const running = this.send(bot, pictureKey(bot))
        this.shown.confirming(running)
        return running
      }
    })
  }

  /** Includes reads before network admission, then the receipt writer without quit's 2s cutoff. */
  holdForProfileSwitch(): { settled: Promise<void>; resume: () => void } {
    const settled = this.queue.hold().then(() => this.shown.settled())
    return {
      settled,
      resume: () => {
        this.queue.resume()
        for (const id of this.sent.keys()) {
          this.sent.delete(id)
        }
        this.refused.clear()
        this.owed.clear()
        this.changedWhileSending.clear()
        this.changed()
      }
    }
  }

  changed(): void {
    if (this.queue.paused) {
      return
    }
    this.writes++
    this.refused.clear()
    this.owed.clear()
    this.shown.stepped()
    this.pass()
  }

  retryOwed(why: ConnectorBack): void {
    if (this.queue.paused) {
      return
    }
    if (why === 'answered') {
      this.shown.answered()
    } else {
      this.shown.stepped()
    }
    this.writes += why === 'signedIn' ? 1 : 0
    this.recoveries += why === 'recovered' ? 1 : 0
    for (const botId of this.owed.take(why)) {
      this.sent.delete(botId)
      if (!this.queue.sending.has(botId)) {
        this.resend(botId)
      }
    }
    if (why === 'signedIn') {
      this.pass()
    }
  }

  iconStored(botId: string): void {
    if (this.queue.paused) {
      return
    }
    this.queue.icons.set(botId, (this.queue.icons.get(botId) ?? 0) + 1)
    this.shown.stepped()
    this.owed.delete(botId)
    this.sent.delete(botId)
    if (!this.queue.sending.has(botId)) {
      this.resend(botId)
    }
  }

  private resend(botId: string): void {
    if (this.queue.paused || !this.deps.bots.enabled()) {
      return
    }
    const bot = this.lookup.byId(botId)
    if (bot && (bot.slack || bot.github) && bot.avatar) {
      this.queue.queued.set(bot.id, bot)
      this.queue.pump()
    }
  }

  private pass(fromTimer = false): void {
    if (this.queue.paused) {
      return
    }
    if (!this.deps.bots.enabled()) {
      this.queue.prepared.clear()
      this.queue.queued.clear()
      return
    }
    let waiting = false
    const present = new Set<string>()
    const account = this.sent.account()
    for (const bot of this.deps.bots.list()) {
      present.add(bot.id)
      if (!fromTimer && (!(bot.slack || bot.github) || !bot.avatar || !lookOf(bot))) {
        this.queue.prepared.delete(bot.id)
      }
      if (!(bot.slack || bot.github) || !bot.avatar || (fromTimer && this.owed.has(bot.id))) {
        this.queue.queued.delete(bot.id)
        continue
      }
      const flying = this.queue.sending.get(bot.id)
      if (flying !== undefined) {
        if (flying !== pictureKey(bot)) {
          this.changedWhileSending.add(bot.id)
        }
        continue
      }
      if (this.sent.took(bot.id, pictureKey(bot), account)) {
        this.queue.queued.delete(bot.id)
        continue
      }
      const refused = this.refused.get(bot.id)
      if (refused?.avatar === pictureKey(bot) && Date.now() < refused.until) {
        waiting = true
        continue
      }
      this.queue.queued.set(bot.id, bot)
    }
    this.queue.prune(present, fromTimer)
    if (!fromTimer) {
      for (const kept of [this.owed, this.sent, this.refused]) {
        for (const id of kept.keys()) {
          if (!present.has(id)) {
            kept.delete(id)
          }
        }
      }
    }
    if (waiting) {
      this.queue.retryLater(RETRY_MS)
    }
    this.queue.pump()
  }

  private async send(bot: SyncedBot, avatar: string): Promise<void> {
    const parsed = parseBotAvatar(bot.avatar)
    if (parsed?.kind !== 'mascot' && parsed?.kind !== 'upload') {
      return
    }
    const cloud = this.deps.cloud()
    if (!cloud || this.sent.account() === null) {
      return
    }
    this.queue.sending.set(bot.id, avatar)
    const writes = this.writes
    const recoveries = this.recoveries
    const icons = this.queue.icons.get(bot.id)
    let sent = false
    let refused = false
    let carried = false
    let left = false
    let sentAs: string | null = null
    let signInNeeded = false
    try {
      const png = parsed.kind === 'upload' ? await this.deps.bots.readAvatarImage(bot.id) : null
      const icon = parsed.kind === 'mascot' ? await this.queue.mascotIcon(bot) : null
      const body: ConnectorBotAvatarRequest | null = icon
        ? { v: 1, kind: 'upload', version: icon.version, png: icon.png }
        : parsed.kind === 'mascot'
          ? { v: 1, kind: 'mascot', id: parsed.id }
          : png && { v: 1, kind: 'upload', version: parsed.version, png: png.toString('base64') }
      carried = icon !== null
      const shown = parsed.kind === 'mascot' && !icon ? await this.shown.get(bot.id) : null
      // Read after the last wait, so the record goes by the account the send actually uses.
      const account = this.sent.account()
      sentAs = account
      left =
        parsed.kind === 'mascot' &&
        !icon &&
        shown?.account === account &&
        shown.mascot === parsed.id
      const result: ConnectorResult<unknown> | { ok: true } | null = left
        ? { ok: true }
        : body && (await botsCloudClient(cloud).setAvatar(bot.id, body))
      sent = result?.ok === true
      // Signing out leaves the acknowledged account; a different account invalidates it.
      if (sent && !left && !this.sent.anotherThan(account)) {
        this.shown.mark(
          bot.id,
          carried && parsed.kind === 'mascot' ? { account, mascot: parsed.id } : null
        )
      }
      refused = result?.ok === false && result.error === 'unknown_bot'
      signInNeeded =
        result?.ok === false &&
        (result.error === SIGNED_OUT.error || connectorStopNeedsSignIn(result.error))
    } catch (error) {
      console.error('Failed to send the bot’s picture to the cloud:', error)
    }
    this.queue.sending.delete(bot.id)
    if (carried) {
      this.queue.prepared.delete(bot.id)
    }
    const stepped = writes !== this.writes || icons !== this.queue.icons.get(bot.id)
    if (sent && icons !== this.queue.icons.get(bot.id)) {
      this.sent.delete(bot.id)
      this.changedWhileSending.delete(bot.id)
      this.resend(bot.id)
    } else if (sent) {
      this.owed.delete(bot.id)
      this.sent.set(bot.id, sentAs, avatar)
      if (this.sent.anotherThan(sentAs)) {
        this.resend(bot.id)
      }
      this.queue.prepared.delete(bot.id)
      if (this.changedWhileSending.delete(bot.id) && this.deps.bots.enabled()) {
        this.pass(true)
      }
    } else if (refused && stepped) {
      this.resend(bot.id)
    } else if (refused && carried) {
      this.owed.add(bot.id, true)
    } else if (refused) {
      const before = this.refused.get(bot.id)
      const waitMs = Math.min(
        before?.avatar === avatar ? before.waitMs * 2 : RETRY_MS,
        MAX_REFUSED_WAIT_MS
      )
      this.refused.set(bot.id, { avatar, waitMs, until: Date.now() + waitMs })
      this.queue.retryLater(RETRY_MS)
    } else {
      this.sent.delete(bot.id)
      if (stepped || recoveries !== this.recoveries) {
        this.resend(bot.id)
      } else if (carried || signInNeeded) {
        this.owed.add(bot.id)
      } else {
        this.queue.retryLater(RETRY_MS)
      }
    }
    this.changedWhileSending.delete(bot.id)
    this.queue.pump()
  }
}
