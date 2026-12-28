// The invite emails this host owes. Each waits until Orca Cloud has the share, so nobody is mailed about
// an agent their Orca can't show yet.
import { parseBotAvatar } from '#shared/bot-avatar'
import { withBotShareEmail, type BotShare } from '#shared/bots/sharing/bot-team-shares'
import type { ConnectorBot } from '#shared/connectors/connector-cloud-contract'
import type { Bot } from '#shared/bot-types'
import type { SharedBotsEditor } from '../sharing/bot-team-share-deliveries'
import { sendBotInviteEmail, type BotInviteCloudCall } from './bot-invite-email'

type Invite = Pick<Extract<BotShare, { kind: 'invite' }>, 'shareId' | 'email'>

export class BotInviteMail {
  // The shares the cloud has, from the last hello it took.
  private held: ReadonlySet<string> = new Set()
  private readonly sending = new Set<string>()
  // One at a time: the cloud sends one invite per sharer at once and answers a second with 429.
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly deps: {
      bots: () => {
        list: () => readonly Pick<Bot, 'id' | 'name' | 'avatar' | 'shares'>[]
        update: SharedBotsEditor['update']
      }
      cloudCall: () => BotInviteCloudCall | null
    }
  ) {}

  /** The cloud took a hello listing these bots: what is owed goes out. `held` is the shares it says it
   *  has; from an older cloud, which doesn't say, taking the hello stands for all of them. */
  helloTaken(listed: readonly Pick<ConnectorBot, 'sharedWith'>[], held?: readonly string[]): void {
    const said = listed.flatMap((bot) => bot.sharedWith?.map((share) => share.shareId) ?? [])
    this.held = new Set(held ? said.filter((shareId) => held.includes(shareId)) : said)
    for (const bot of this.deps.bots().list()) {
      for (const share of bot.shares ?? []) {
        if (share.kind === 'invite' && share.emailOwed) {
          void this.send(bot.id, share)
        }
      }
    }
  }

  /** Whether the email went out; false while the cloud doesn't have the share. */
  async send(botId: string, invite: Invite): Promise<boolean> {
    const { shareId } = invite
    if (!this.held.has(shareId) || this.sending.has(shareId)) {
      return false
    }
    this.sending.add(shareId)
    const sent = this.queue
      .then(() => this.mail(botId, invite))
      .catch((error: unknown) => {
        console.warn('[bots] invite email not marked sent:', error)
        return false
      })
      .finally(() => this.sending.delete(shareId))
    this.queue = sent
    return await sent
  }

  private async mail(botId: string, { shareId, email }: Invite): Promise<boolean> {
    const bots = this.deps.bots()
    const bot = bots.list().find((entry) => entry.id === botId)
    // Removed, or dropped by the cloud, while it waited; one that signed in is still listed, as an account.
    if (!this.held.has(shareId) || !bot?.shares?.some((share) => share.shareId === shareId)) {
      return false
    }
    const avatar = parseBotAvatar(bot.avatar)
    const sent = await sendBotInviteEmail(this.deps.cloudCall(), {
      to: email,
      agentName: bot.name,
      ...(avatar?.kind === 'mascot' ? { mascot: avatar.id } : {})
    })
    if (sent) {
      const emailedAt = Date.now()
      await bots.update(botId, (saved) => ({
        shares: withBotShareEmail(saved.shares ?? [], shareId, { emailedAt })
      }))
    }
    return sent
  }
}
