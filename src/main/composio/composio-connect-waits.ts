// The Connects this host is waiting on, per bot and app: each polls its sign-in at Composio until it
// ends or the wait runs out, and a newer Connect or a Cancel replaces it.
import { sameBotHome, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type {
  ComposioConnection,
  ComposioPendingConnect
} from '../../shared/composio/composio-apps'

const CONNECT_WAIT_MS = 10 * 60_000
const CONNECT_POLL_MS = 2_000

export type ComposioConnectCard = { name: string; reason?: 'expired' } | null

const SIGN_IN_BUSY = 'Someone else is signing in to this app. Try again in a few minutes.'

type Wait = ComposioPendingConnect & {
  /** Who pressed, by their Home; null for an agent. */
  by: BotHomeOf | null
  accountId: string
  card: ComposioConnectCard
  timer: ReturnType<typeof setTimeout>
}

export type ComposioConnectWaitsDeps = {
  /** The sign-in as Composio has it now; null when it couldn't be read. */
  read: (accountId: string) => Promise<ComposioConnection | null>
  onChange: () => void
  /** A wait ended: signed in (`connection`), failed, or ran out. */
  ended: (
    botId: string,
    app: string,
    connection: ComposioConnection | null,
    card: ComposioConnectCard,
    by: BotHomeOf | null
  ) => Promise<void>
  now: () => number
}

export class ComposioConnectWaits {
  private readonly waits = new Map<string, Map<string, Wait>>()
  /** Sign-ins whose link is being made, or whose end is being handled. */
  private readonly claims = new Set<{ botId: string; app: string; by: BotHomeOf | null }>()

  constructor(private readonly deps: ComposioConnectWaitsDeps) {}

  of(botId: string): ComposioPendingConnect[] {
    return [...(this.waits.get(botId)?.values() ?? [])].map(({ app, url, startedAt }) => ({
      app,
      url,
      startedAt
    }))
  }

  /** Holds the app for `by` until released; refused while another person's sign-in runs. */
  claim(botId: string, app: string, by: BotHomeOf | null): () => void {
    const making = [...this.claims].find((c) => c.botId === botId && c.app === app && c.by)
    const holder = making?.by ?? this.waits.get(botId)?.get(app)?.by
    if (by && holder && !sameBotHome(holder, by)) {
      throw new Error(SIGN_IN_BUSY)
    }
    const claim = { botId, app, by }
    this.claims.add(claim)
    return () => void this.claims.delete(claim)
  }

  start(
    botId: string,
    app: string,
    by: BotHomeOf | null,
    link: { url: string; accountId: string },
    card: ComposioConnectCard
  ): void {
    this.cancel(botId, app)
    let waits = this.waits.get(botId)
    if (!waits) {
      waits = new Map()
      this.waits.set(botId, waits)
    }
    waits.set(app, {
      app,
      by,
      url: link.url,
      accountId: link.accountId,
      card,
      startedAt: this.deps.now(),
      timer: setTimeout(() => void this.poll(botId, app), CONNECT_POLL_MS)
    })
    this.deps.onChange()
  }

  /** `by` a teammate ends only their own; the owner, or with none named, anyone's. */
  cancel(botId: string, app: string, by: BotHomeOf | null = null): void {
    const wait = this.waits.get(botId)?.get(app)
    if (!wait) {
      return
    }
    if (by && by !== 'owner' && !(wait.by && sameBotHome(wait.by, by))) {
      throw new Error(SIGN_IN_BUSY)
    }
    clearTimeout(wait.timer)
    this.waits.get(botId)?.delete(app)
    this.deps.onChange()
  }

  cancelAll(botId: string): void {
    for (const app of this.waits.get(botId)?.keys() ?? []) {
      this.cancel(botId, app)
    }
  }

  /** A deleted bot's waits, dropped without telling anyone. */
  forget(botId: string): void {
    for (const wait of this.waits.get(botId)?.values() ?? []) {
      clearTimeout(wait.timer)
    }
    this.waits.delete(botId)
  }

  private async poll(botId: string, app: string): Promise<void> {
    const wait = this.waits.get(botId)?.get(app)
    if (!wait) {
      return
    }
    const connection = await this.deps.read(wait.accountId).catch(() => null)
    // A newer Connect or a Cancel replaced this wait while the read was out.
    if (this.waits.get(botId)?.get(app) !== wait) {
      return
    }
    const ended =
      (connection && connection.status !== 'pending') ||
      this.deps.now() - wait.startedAt >= CONNECT_WAIT_MS
    if (!ended) {
      wait.timer = setTimeout(() => void this.poll(botId, app), CONNECT_POLL_MS)
      return
    }
    this.waits.get(botId)?.delete(app)
    // The end drops the app's other accounts, which would take a new sign-in's too.
    const release = this.claim(botId, app, wait.by)
    const done = connection?.status === 'active' ? connection : null
    await this.deps.ended(botId, app, done, wait.card, wait.by).finally(release)
  }
}
