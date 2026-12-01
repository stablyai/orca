import { parseBotAvatar } from '../../shared/bot-avatar'
import type { ConnectorBotAvatarRequest } from '../../shared/connector-bot-slack-contract'
import type { BotController } from '../bots/bot-controller'
import type { BotSlackIcons } from '../bots/bot-slack-icon-store'
import type { BotSlackIconShownRecords } from '../bots/bot-slack-icon-shown'
import { BotAvatarOwed } from './bot-avatar-owed'
import { connectorStopNeedsSignIn, SIGNED_OUT } from './connector-cloud-request'
import { BotAvatarSent, pictureKey } from './bot-avatar-sent'
import { BotAvatarQueue, type SyncedBot } from './bot-avatar-queue'
import { botsCloudClient } from './bots-cloud-client'
import type { ConnectorCloud } from './connector-cloud'

const RETRY_MS = 60_000
// A picture the cloud refused for a bot it doesn't know (yet: the hello registering it may still be
// on its way) waits this long, doubling per refusal up to the cap, unless a bot write comes first.
const MAX_REFUSED_WAIT_MS = 30 * 60_000

export type BotAvatarDependencies = {
  bots: Pick<BotController, 'enabled' | 'readAvatarImage'> & {
    list: () => SyncedBot[]
    slackIcons: Pick<BotSlackIcons, 'read' | 'shownRecords'>
  }
  cloud: () => (Pick<ConnectorCloud, 'call'> & Pick<ConnectorCloud, 'knownAccount'>) | null
}

export class BotAvatarDelivery {
  readonly sent = new BotAvatarSent(() => this.deps.cloud()?.knownAccount())
  // Per bot, the avatar the cloud refused as an unknown bot, and until when it waits.
  readonly refused = new Map<string, { avatar: string; waitMs: number; until: number }>()
  // Bots a pass met mid-send: their picture may have changed since.
  readonly changedWhileSending = new Set<string>()
  // Real steps so far (bot writes, a sign-in), so a failure or refusal that crossed one goes again.
  writes = 0
  // Poll outages ended so far, so a failure (never a refusal) that crossed one goes again.
  recoveries = 0
  readonly owed = new BotAvatarOwed()
  readonly shown: BotSlackIconShownRecords
  readonly queue: BotAvatarQueue

  constructor(
    private readonly deps: BotAvatarDependencies,
    private readonly steps: { pass: (fromTimer?: boolean) => void; resend: (botId: string) => void }
  ) {
    this.shown = deps.bots.slackIcons.shownRecords
    this.queue = new BotAvatarQueue({
      enabled: () => this.deps.bots.enabled(),
      read: (id) => this.deps.bots.slackIcons.read(id),
      retry: () => this.steps.pass(true),
      send: (bot) => {
        const running = this.send(bot, pictureKey(bot))
        this.shown.confirming(running)
        return running
      }
    })
  }

  private async send(bot: SyncedBot, avatar: string): Promise<void> {
    const parsed = parseBotAvatar(bot.avatar)
    // An emoji or the initial leaves the app's icon as it is.
    if (parsed?.kind !== 'mascot' && parsed?.kind !== 'upload') {
      return
    }
    const cloud = this.deps.cloud()
    // Signed out, nothing can be taken and nothing waits on a timer: the next sign-in's pass sends it.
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
      // The drawing the cloud last took for this bot, kept across restarts by the icon store.
      const shown = parsed.kind === 'mascot' && !icon ? await this.shown.get(bot.id) : null
      // Read after the last wait, so the hold-back and the record go by the account the send goes as.
      const account = this.sent.account()
      sentAs = account
      // The window draws a new look right after the write: until it does, Slack keeps the last drawing.
      left =
        parsed.kind === 'mascot' &&
        !icon &&
        shown?.account === account &&
        shown.mascot === parsed.id
      const result = left
        ? ({ ok: true } as const)
        : body && (await botsCloudClient(cloud).setAvatar(bot.id, body))
      sent = result?.ok === true
      // Marked unless another account signed in during the send: which one took it is unknown then. A
      // sign-out or quit's fence (no account now) leaves the account the send went as.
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
    // A drawing's bytes are held only while its send is out; whatever comes next reads them again.
    if (carried) {
      this.queue.prepared.delete(bot.id)
    }
    // A bot write or a new drawing came in while this one was on its way.
    const stepped = writes !== this.writes || icons !== this.queue.icons.get(bot.id)
    if (sent && icons !== this.queue.icons.get(bot.id)) {
      // An icon was kept after this send read none: it goes next.
      this.sent.delete(bot.id)
      this.changedWhileSending.delete(bot.id)
      this.steps.resend(bot.id)
    } else if (sent) {
      this.owed.delete(bot.id)
      this.sent.set(bot.id, sentAs, avatar)
      // Another account signed in while it was out: its sign-in pass skipped this bot, so it goes again.
      if (this.sent.anotherThan(sentAs)) {
        this.steps.resend(bot.id)
      }
      this.queue.prepared.delete(bot.id)
      // The picture may have changed while this one was on its way: only then is the roster read again.
      // While bots are off, turning them on reads it again.
      // Not a real step for other bots: ones owed a drawing keep waiting for theirs.
      if (this.changedWhileSending.delete(bot.id) && this.deps.bots.enabled()) {
        this.steps.pass(true)
      }
    } else if (refused && stepped) {
      // A bot write meanwhile may have registered it, or changed its picture: that write's own pass skipped
      // this bot while it was in flight, so only this bot goes again.
      this.steps.resend(bot.id)
    } else if (refused && carried) {
      // The cloud doesn't know this bot yet, and the picture is a drawing: its bytes wait for a real step
      // (the write that links the bot is one) rather than going again on the backoff timer.
      this.owed.add(bot.id, true)
    } else if (refused) {
      // The cloud doesn't know this bot: it is asked again less and less often, or after a write.
      const before = this.refused.get(bot.id)
      const waitMs = Math.min(
        before?.avatar === avatar ? before.waitMs * 2 : RETRY_MS,
        MAX_REFUSED_WAIT_MS
      )
      this.refused.set(bot.id, { avatar, waitMs, until: Date.now() + waitMs })
      this.queue.retryLater(RETRY_MS)
    } else {
      // The cloud may have taken it before the answer was lost: what it holds is unknown.
      this.sent.delete(bot.id)
      // A real step that came in meanwhile still gets its try for this bot (its own pass skipped it in
      // flight); other bots already had theirs.
      if (stepped || recoveries !== this.recoveries) {
        this.steps.resend(bot.id)
      } else if (carried || signInNeeded) {
        // A drawing, or any picture while the account must sign in again, waits for a real step (the
        // sign-in is one), never the minute timer.
        this.owed.add(bot.id)
      } else {
        this.queue.retryLater(RETRY_MS)
      }
    }
    this.changedWhileSending.delete(bot.id)
    this.queue.pump()
  }
}
