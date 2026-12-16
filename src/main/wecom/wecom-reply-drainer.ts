// Drains filled WeCom rows from Orca's shared reply journal, with bounded backoff retry.
// A row counts as sent only after the platform acknowledged the frame, so a refused or timed-out
// reply stays owed and is tried again instead of being reported as delivered.
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { weComReplyAccount } from '../../shared/connector-bot-wecom-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import {
  drainLocalReplies,
  localReplyText
} from '../external-conversations/local-connector-replies'
import { deliverWeComParts } from './wecom-parts'
import { sendBoundPart, type WeComPost, type WeComReplySender } from './wecom-bridge-delivery'
import { parseWeComConversationExternalId } from './wecom-message-text'
import {
  WECOM_REPLY_BINDING_TTL_MS,
  type WeComStateStore,
  type WeComReplyBinding
} from './wecom-state-store'

const OUTBOX_PAGE_SIZE = 50
const OUTBOX_RETRY_BASE_MS = 1_000
const OUTBOX_RETRY_MAX_MS = 30_000
/** A reply the platform keeps refusing is given up on after this many tries, never claimed as sent. */
export const MAX_DELIVERY_ATTEMPTS = 8

type FilledRow = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export type WeComReplyDrainerDeps = {
  stateStore: WeComStateStore
  replyJournal: () => ConnectorReplyJournal | null
  authorizeReply?: (binding: WeComReplyBinding) => boolean
  post?: WeComPost
  send: WeComReplySender
  listBotIds: () => string[]
  /**
   * The platform's receipt for a placeholder that was sent: true/false once it answered, undefined
   * when it has not said anything within this host's budget.
   */
  placeholderOutcome?: (externalId: string, deliveryId: string) => Promise<boolean | undefined>
  /** Releases a placeholder receipt this row will never read, so a quiet or dropped row holds none. */
  forgetPlaceholder?: (externalId: string, deliveryId: string) => void
  now?: () => number
  retryBaseMs?: number
}

export class WeComReplyDrainer {
  private readonly deps: WeComReplyDrainerDeps
  private readonly now: () => number
  private readonly retryBaseMs: number
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retryAttempts = new Map<string, number>()
  /** Rows this drain has given up on, with the reason: a log line each, never a delivery claim. */
  private readonly abandoned = new Map<string, string>()
  /** Failed sends per row, so a permanently refused reply stops instead of retrying for ever. */
  private readonly attempts = new Map<string, number>()
  /** Cleared bots keep their generation, so a drain already in flight cannot re-arm a retry. */
  private readonly generation = new Map<string, number>()
  /** Stopped for good: no new delivery starts and no retry is armed, whatever is still in flight. */
  private stopped = false

  constructor(deps: WeComReplyDrainerDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.retryBaseMs = deps.retryBaseMs ?? OUTBOX_RETRY_BASE_MS
  }

  stop(): void {
    this.stopped = true
    // Every bot this drainer knows about, plus any it is draining right now: a bot that never saw
    // clearBot must not re-arm its retry from a drain that was already in flight at stop time.
    for (const wecomBotId of [...this.generation.keys(), ...this.running.keys()]) {
      this.generation.set(wecomBotId, (this.generation.get(wecomBotId) ?? 0) + 1)
    }
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer)
    }
    this.retryTimers.clear()
    this.retryAttempts.clear()
    this.again.clear()
    this.abandoned.clear()
    this.attempts.clear()
  }

  clearBot(wecomBotId: string): void {
    const timer = this.retryTimers.get(wecomBotId)
    if (timer) {
      clearTimeout(timer)
      this.retryTimers.delete(wecomBotId)
    }
    this.retryAttempts.delete(wecomBotId)
    this.generation.set(wecomBotId, (this.generation.get(wecomBotId) ?? 0) + 1)
    for (const map of [this.abandoned, this.attempts]) {
      for (const key of map.keys()) {
        if (key.startsWith(`${wecomBotId}\0`)) {
          map.delete(key)
        }
      }
    }
  }

  async drain(onlyWeComBotId?: string): Promise<void> {
    if (this.stopped) {
      return
    }
    const journal = this.deps.replyJournal()
    if (!journal) {
      return
    }
    const botIds = onlyWeComBotId ? [onlyWeComBotId] : this.deps.listBotIds()
    await Promise.all(botIds.map((wecomBotId) => this.drainSingleFlight(journal, wecomBotId)))
  }

  private drainSingleFlight(journal: ConnectorReplyJournal, wecomBotId: string): Promise<void> {
    const existing = this.running.get(wecomBotId)
    if (existing) {
      this.again.add(wecomBotId)
      return existing
    }
    const run = (async () => {
      do {
        this.again.delete(wecomBotId)
        await this.drainBot(journal, wecomBotId)
      } while (this.again.has(wecomBotId))
    })().finally(() => {
      this.running.delete(wecomBotId)
    })
    this.running.set(wecomBotId, run)
    return run
  }

  private async drainBot(journal: ConnectorReplyJournal, wecomBotId: string): Promise<void> {
    const startedInGeneration = this.generation.get(wecomBotId) ?? 0
    const account = weComReplyAccount(wecomBotId)
    let after: string | null = null
    let hadFailure = false
    for (;;) {
      let page: JournalConnectorReplyRow[]
      try {
        page = await journal.readOwed(account, after, OUTBOX_PAGE_SIZE)
      } catch (error: unknown) {
        console.warn('[wecom] could not read the reply outbox', error)
        this.scheduleRetry(wecomBotId, startedInGeneration)
        return
      }
      after = page.at(-1)?.deliveryId ?? after
      await drainLocalReplies(
        journal,
        account,
        'wecom',
        page,
        async (first, ids) => this.deliver(first, ids, wecomBotId),
        (error: unknown) => {
          hadFailure = true
          console.warn('[wecom] reply delivery failed; will retry', {
            wecomBotId,
            reason: error instanceof Error ? error.message : 'unknown'
          })
        },
        (first, ids) => {
          for (const deliveryId of ids) {
            this.deps.stateStore.forgetReplyBinding(first.conversation.externalId, deliveryId)
          }
        }
      )
      if (page.length < OUTBOX_PAGE_SIZE) {
        break
      }
    }
    if (hadFailure) {
      this.scheduleRetry(wecomBotId, startedInGeneration)
      return
    }
    this.retryAttempts.delete(wecomBotId)
  }

  private async deliver(
    row: FilledRow,
    ids: readonly string[],
    wecomBotId: string
  ): Promise<boolean> {
    if (this.stopped) {
      // A row still owed stays owed: nothing is sent, and nothing is reported as delivered. Its
      // receipts can no longer be read on this lifecycle either.
      this.releaseReceipts(row, ids)
      return false
    }
    const parsed = parseWeComConversationExternalId(row.conversation.externalId)
    if (!parsed || parsed.wecomBotId !== wecomBotId) {
      return false
    }
    const now = this.now()
    const generation = this.generation.get(wecomBotId)
    const binding = ids
      .map((id) => this.deps.stateStore.getReplyBinding(row.conversation.externalId, id))
      .find(
        (candidate) =>
          candidate &&
          candidate.wecomBotId === wecomBotId &&
          now - candidate.createdAt <= WECOM_REPLY_BINDING_TTL_MS &&
          !this.abandoned.has(`${wecomBotId}\0${candidate.deliveryId}`)
      )
    if (!binding) {
      this.releaseReceipts(row, ids)
      return false
    }
    const key = `${wecomBotId}\0${binding.deliveryId}`
    const text = localReplyText(row.fill)
    if (text === null) {
      // A quiet turn sends nothing, so its receipts are no longer needed.
      this.releaseReceipts(row, ids)
    }
    if (text !== null) {
      const accepted = binding.streamId
        ? await this.deps.placeholderOutcome?.(row.conversation.externalId, binding.deliveryId)
        : undefined
      if (this.stopped || generation !== this.generation.get(wecomBotId)) {
        // Stopped while waiting for the receipt: the row stays owed and nothing is sent. The
        // receipt was already read out, so nothing is left behind.
        return false
      }
      try {
        await deliverWeComParts(
          text,
          binding.acknowledged ?? 0,
          async (content, index) => {
            const current = this.deps.stateStore.getReplyBinding(
              row.conversation.externalId,
              binding.deliveryId
            )
            if (
              this.stopped ||
              generation !== this.generation.get(wecomBotId) ||
              current?.reqId !== binding.reqId
            ) {
              throw new Error('wecom_stale_binding')
            }
            if (
              this.deps.authorizeReply &&
              !ids.every((id) => {
                const entry = this.deps.stateStore.getReplyBinding(row.conversation.externalId, id)
                return entry && this.deps.authorizeReply?.(entry)
              })
            ) {
              throw new Error('wecom_access_revoked')
            }
            await sendBoundPart(
              this.deps,
              binding,
              parsed.conversationId,
              content,
              index,
              accepted,
              now
            )
          },
          (acknowledged) =>
            this.deps.stateStore.updateReplyBinding(binding.externalId, binding.deliveryId, {
              acknowledged
            })
        )
      } catch (error: unknown) {
        if (generation !== this.generation.get(wecomBotId)) {
          return false
        }
        if (error instanceof Error && error.message === 'wecom_not_connected') {
          throw error
        }
        if (error instanceof Error && error.message === 'wecom_access_revoked') {
          this.releaseReceipts(row, ids)
          for (const id of ids) {
            this.deps.stateStore.forgetReplyBinding(row.conversation.externalId, id)
          }
          return false
        }
        this.attempts.set(key, (this.attempts.get(key) ?? 0) + 1)
        if ((this.attempts.get(key) ?? 0) >= MAX_DELIVERY_ATTEMPTS) {
          this.releaseReceipts(row, ids)
          this.giveUp(key, wecomBotId, binding.deliveryId, 'refused_too_often')
        }
        throw error
      }
    }
    if (generation !== this.generation.get(wecomBotId)) {
      return false
    }
    // Only now, after the platform acked, do these deliveries stop being owed.
    this.releaseReceipts(row, ids)
    this.attempts.delete(key)
    return true
  }

  /** Releases the receipts of every delivery this group answers, and only that conversation's. */
  private releaseReceipts(row: FilledRow, ids: readonly string[]): void {
    for (const deliveryId of ids) {
      this.deps.forgetPlaceholder?.(row.conversation.externalId, deliveryId)
    }
  }

  /** One log line per row this drain stops trying; the row itself stays owed. */
  private giveUp(key: string, wecomBotId: string, deliveryId: string, reason: string): void {
    if (this.abandoned.has(key)) {
      return
    }
    this.abandoned.set(key, reason)
    console.warn('[wecom] giving up on a reply; it stays owed and is not reported as delivered', {
      wecomBotId,
      deliveryId,
      reason
    })
  }

  private scheduleRetry(wecomBotId: string, startedInGeneration: number): void {
    if (this.stopped) {
      return
    }
    // A bot cleared while this drain ran keeps its generation: nothing may re-arm its timer.
    if ((this.generation.get(wecomBotId) ?? 0) !== startedInGeneration) {
      return
    }
    if (this.retryTimers.has(wecomBotId)) {
      return
    }
    const attempt = this.retryAttempts.get(wecomBotId) ?? 0
    this.retryAttempts.set(wecomBotId, attempt + 1)
    const delayMs = Math.min(OUTBOX_RETRY_MAX_MS, this.retryBaseMs * 2 ** attempt)
    const timer = setTimeout(() => {
      this.retryTimers.delete(wecomBotId)
      void this.drain(wecomBotId)
    }, delayMs)
    timer.unref?.()
    this.retryTimers.set(wecomBotId, timer)
  }
}
