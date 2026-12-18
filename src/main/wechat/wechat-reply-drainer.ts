// Drains filled WeChat rows from Orca's shared journal reply outbox with bounded backoff retry.
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import {
  drainLocalReplies,
  localReplyText
} from '../external-conversations/local-connector-replies'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { WechatApiClient } from './wechat-api-client'
import { wechatReplyAccount } from './wechat-addressing'
import type { WechatStateStore } from './wechat-state-store'

const OUTBOX_PAGE_SIZE = 50
const OUTBOX_RETRY_BASE_MS = 1_000
const OUTBOX_RETRY_MAX_MS = 30_000

type FilledRow = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }
type Filled = FilledRow

export type WechatReplyDrainerDeps = {
  stateStore: WechatStateStore
  getClient: (wechatBotId: string) => WechatApiClient | null
  listConnectedBotIds: () => string[]
  replyJournal?: () => ConnectorReplyJournal | null
  retryBaseMs?: number
}

export class WechatReplyDrainer {
  private readonly deps: WechatReplyDrainerDeps
  private readonly retryBaseMs: number
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retryAttempts = new Map<string, number>()
  /** Bumped on stop or clear so a drain still in flight knows its account is gone. */
  private readonly generations = new Map<string, number>()
  /** Answer groups a page boundary split: their rows are held until the last row is seen, so
   *  one answer is never sent twice from two pages. */
  private readonly pendingGroups = new Map<string, Filled[]>()

  constructor(deps: WechatReplyDrainerDeps) {
    this.deps = deps
    this.retryBaseMs = deps.retryBaseMs ?? OUTBOX_RETRY_BASE_MS
  }

  stop(): void {
    this.again.clear()
    this.pendingGroups.clear()
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer)
    }
    this.retryTimers.clear()
    this.retryAttempts.clear()
    for (const id of this.generations.keys()) {
      this.generations.set(id, (this.generations.get(id) ?? 0) + 1)
    }
  }

  clearBot(wechatBotId: string): void {
    this.again.delete(wechatBotId)
    for (const key of this.pendingGroups.keys()) {
      if (key.startsWith(`${wechatBotId}\0`)) {
        this.pendingGroups.delete(key)
      }
    }
    const timer = this.retryTimers.get(wechatBotId)
    if (timer) {
      clearTimeout(timer)
      this.retryTimers.delete(wechatBotId)
    }
    this.retryAttempts.delete(wechatBotId)
    this.generations.set(wechatBotId, (this.generations.get(wechatBotId) ?? 0) + 1)
  }

  async drain(onlyWechatBotId?: string): Promise<void> {
    const journal = this.deps.replyJournal?.() ?? null
    if (!journal) {
      return
    }
    const ids = onlyWechatBotId ? [onlyWechatBotId] : this.deps.listConnectedBotIds()
    await Promise.all(ids.map((id) => this.drainSingleFlight(journal, id)))
  }

  private drainSingleFlight(journal: ConnectorReplyJournal, wechatBotId: string): Promise<void> {
    const existing = this.running.get(wechatBotId)
    if (existing) {
      this.again.add(wechatBotId)
      return existing
    }
    const run = (async () => {
      do {
        this.again.delete(wechatBotId)
        await this.drainBot(journal, wechatBotId)
      } while (this.again.has(wechatBotId))
    })().finally(() => {
      this.running.delete(wechatBotId)
    })
    this.running.set(wechatBotId, run)
    return run
  }

  private async drainBot(journal: ConnectorReplyJournal, wechatBotId: string): Promise<void> {
    const client = this.deps.getClient(wechatBotId)
    if (!client) {
      return
    }
    // A stop or clear mid-drain invalidates this run: every wait and send checks it first.
    const generation = this.generations.get(wechatBotId) ?? 0
    // Register the run so stop() increments an existing key: a drain that never inserted one
    // would survive a stop and keep sending after invalidation.
    this.generations.set(wechatBotId, generation)
    const stale = (): boolean => (this.generations.get(wechatBotId) ?? 0) !== generation
    const account = wechatReplyAccount(wechatBotId)
    // Page with a cursor so rows that keep failing don't hide the rows behind them.
    let after: string | null = null
    let hadFailure = false
    for (;;) {
      let page: JournalConnectorReplyRow[]
      try {
        page = await journal.readOwed(account, after, OUTBOX_PAGE_SIZE)
      } catch (error) {
        console.warn('[wechat] could not read reply outbox', error)
        if (!stale()) {
          this.scheduleRetry(wechatBotId)
        }
        return
      }
      if (stale()) {
        return
      }
      after = page.at(-1)?.deliveryId ?? after
      // Rows of one answer can straddle a page boundary: hold a group whose head row is not
      // the page's first row until its remaining rows arrive, so it sends once, whole.
      const complete: Filled[] = []
      const held: Filled[] = []
      const byGroup = new Map<string, Filled[]>()
      for (const row of page) {
        if (row.account !== account || row.conversation.source !== 'wechat' || !row.fill) {
          continue
        }
        const key = `${wechatBotId}\0${row.conversation.externalId}\0${row.fill.answerDeliveryId}`
        byGroup.set(key, [...(byGroup.get(key) ?? []), { ...row, fill: row.fill }])
      }
      for (const [key, rows] of byGroup) {
        const pending = this.pendingGroups.get(key)
        if (pending) {
          complete.push(...pending, ...rows)
          this.pendingGroups.delete(key)
        } else if (page.length === OUTBOX_PAGE_SIZE && rows[0].deliveryId !== page[0].deliveryId) {
          held.push(...rows)
          this.pendingGroups.set(key, rows)
        } else {
          complete.push(...rows)
        }
      }
      await drainLocalReplies(
        journal,
        account,
        'wechat',
        [...complete, ...held],
        async (first, ids) => {
          if (stale()) {
            return false
          }
          await this.sendRow(client, wechatBotId, first, ids)
          return true
        },
        (error) => {
          hadFailure = true
          console.warn('[wechat] reply delivery failed; will retry', { wechatBotId, error })
        }
      )
      if (page.length < OUTBOX_PAGE_SIZE) {
        break
      }
    }
    if (hadFailure) {
      if (!stale()) {
        this.scheduleRetry(wechatBotId)
      }
      return
    }
    this.retryAttempts.delete(wechatBotId)
  }

  private async sendRow(
    client: WechatApiClient,
    wechatBotId: string,
    row: FilledRow,
    _deliveryIds: readonly string[]
  ): Promise<void> {
    const markdown = localReplyText(row.fill)
    if (markdown === null) {
      return
    }
    // The conversation's externalId names its peer: wechat:<wechatBotId>:<userId>.
    const peerUserId = parseWechatConversationPeer(row.conversation.externalId)
    if (!peerUserId) {
      return
    }
    // The token of the message this row answers. Admission passes the inbound WeChat id as the
    // delivery identity, and the bridge stores each message's token under that same id; a row
    // whose message carried none sends without one, never with a later message's token. A
    // lookup miss (including after eviction) sends without one rather than borrowing a later
    // message's context.
    const contextToken = this.deps.stateStore.messageContextToken(wechatBotId, row.deliveryId)
    // sendTextMessage checks errcode through sendItems, so a rejected answer stays owed.
    await client.sendTextMessage({ toUserId: peerUserId, text: markdown, contextToken })
  }

  private scheduleRetry(wechatBotId: string): void {
    if (this.retryTimers.has(wechatBotId)) {
      return
    }
    const attempt = this.retryAttempts.get(wechatBotId) ?? 0
    this.retryAttempts.set(wechatBotId, attempt + 1)
    const delayMs = Math.min(OUTBOX_RETRY_MAX_MS, this.retryBaseMs * 2 ** attempt)
    const timer = setTimeout(() => {
      this.retryTimers.delete(wechatBotId)
      void this.drain(wechatBotId)
    }, delayMs)
    timer.unref?.()
    this.retryTimers.set(wechatBotId, timer)
  }
}

export function parseWechatConversationPeer(externalId: string): string | null {
  const parts = externalId.split(':')
  // wechat:<wechatBotId>:<userId>; the bot id itself contains no colon.
  return parts.length === 3 && parts[0] === 'wechat' && parts[2].length > 0 ? parts[2] : null
}
