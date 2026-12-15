// Posts an account's owed answers back into the exact DM they came from, one bound context at a time.
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { Bot } from '../../shared/bot-types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import {
  WEIXIN_REPLY_CONTEXT_MISSING,
  WEIXIN_REPLY_CONTEXT_STALE
} from '../../shared/connector-bot-weixin-contract'
import { outcomeSentence } from '../connector-cloud/connector-reply-outcome-sentence'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { parseWeixinConversationExternalId, parseWeixinDeliveryId } from './weixin-addressing'
import { WeixinApiError } from './weixin-api-types'
import type { WeixinProtocolClient } from './weixin-protocol-client'
import type { WeixinReplyBinding, WeixinStateStore } from './weixin-state-store'

const PAGE_ROWS = 50
/** A context this old is not risked: replying would guess at a conversation that may have moved on. */
export const WEIXIN_REPLY_CONTEXT_TTL_MS = 24 * 60 * 60 * 1000
/** No documented text cap; this keeps one answer to a few readable bubbles. */
export const WEIXIN_MAX_TEXT_CHARS = 1_500
const SILENT_OUTCOMES = new Set(['quiet', 'unattributed', 'stop_covered'])

export const weixinReplyAccount = (ilinkBotId: string): string => `weixin:${ilinkBotId}`

/** Marks a leaving account's owed answers handled: a disconnected account leaves no dangling debt. */
export async function clearOwedWeixinReplies(
  journal: ConnectorReplyJournal | null,
  ilinkBotId: string
): Promise<void> {
  if (!journal) {
    return
  }
  for (let page = 0; page < 20; page += 1) {
    const rows = await journal
      .readOwed(weixinReplyAccount(ilinkBotId), null, PAGE_ROWS)
      .catch(() => [])
    if (rows.length === 0) {
      return
    }
    await journal
      .sent(rows.map((row) => ({ account: row.account, deliveryId: row.deliveryId })))
      .catch(() => undefined)
    if (rows.length < PAGE_ROWS) {
      return
    }
  }
}

export type WeixinReplyProblem =
  | typeof WEIXIN_REPLY_CONTEXT_MISSING
  | typeof WEIXIN_REPLY_CONTEXT_STALE

export type DrainWeixinOutboxParams = {
  journal: ConnectorReplyJournal
  ilinkBotId: string
  client: WeixinProtocolClient
  stateStore: WeixinStateStore
  getBot: () => Bot | null
  onProblem?: (problem: WeixinReplyProblem) => void
  /** At least one answer was posted, so an older "reply paused" reason no longer holds. */
  onDelivered?: () => void
  now?: () => number
}

function chunkText(text: string): string[] {
  const chunks: string[] = []
  let rest = text
  while (rest.length > 0) {
    const slice = sliceAtCodeUnitLimit(rest, WEIXIN_MAX_TEXT_CHARS)
    chunks.push(slice)
    rest = rest.slice(slice.length)
  }
  return chunks
}

export function weixinAnswerText(
  fill: NonNullable<JournalConnectorReplyRow['fill']>,
  botName: string
): string | null {
  if (SILENT_OUTCOMES.has(fill.outcome)) {
    return null
  }
  const prose = fill.prose?.trim()
  if (prose) {
    return prose
  }
  const sentence = outcomeSentence(fill.outcome, botName, fill.toolsRan)
  return fill.outcome === 'no_answer' ? `_${sentence}_` : sentence
}

export class WeixinReplyDrain {
  constructor(private readonly params: DrainWeixinOutboxParams) {}

  private now(): number {
    return this.params.now?.() ?? Date.now()
  }

  /** Reads every page; false when a failure stopped it and the same rows are owed again. */
  async drain(): Promise<boolean> {
    // An answer split across pages is posted once: later rows of the same answer are only acked.
    const posted = new Set<string>()
    let after: string | null = null
    for (;;) {
      const page = await this.params.journal.readOwed(
        weixinReplyAccount(this.params.ilinkBotId),
        after,
        PAGE_ROWS
      )
      after = page.at(-1)?.deliveryId ?? after
      const groups = new Map<string, JournalConnectorReplyRow[]>()
      for (const row of page) {
        const key = `${row.conversation.externalId}\0${row.fill?.answerDeliveryId ?? row.deliveryId}`
        groups.set(key, [...(groups.get(key) ?? []), row])
      }
      for (const [key, group] of groups) {
        if (posted.has(key)) {
          await this.ack(group)
          continue
        }
        if (!(await this.drainAnswer(group, key, posted))) {
          return false
        }
      }
      if (page.length < PAGE_ROWS) {
        return true
      }
    }
  }

  private ack(group: JournalConnectorReplyRow[]): Promise<void> {
    return this.params.journal
      .sent(group.map((row) => ({ account: row.account, deliveryId: row.deliveryId })))
      .catch(() => undefined)
  }

  /**
   * The context this answer may post with: its own message first, then (only when nothing has been
   * sent yet) the earliest still-valid message that provably shares this merged answer. Never the
   * conversation's newest message and never another sign-in's context.
   */
  private resolveContext(
    group: JournalConnectorReplyRow[],
    answered: { messageKey: string } | null,
    externalId: string,
    userId: string
  ): { messageKey: string; binding: WeixinReplyBinding } | { problem: WeixinReplyProblem } {
    const { stateStore, ilinkBotId } = this.params
    const candidates: string[] = []
    if (answered) {
      candidates.push(answered.messageKey)
    }
    for (const row of group) {
      const rowMessage = parseWeixinDeliveryId(row.deliveryId)
      if (rowMessage && rowMessage.ilinkBotId === ilinkBotId) {
        candidates.push(rowMessage.messageKey)
      }
    }
    let sawExpired = false
    for (const messageKey of new Set(candidates)) {
      const binding = stateStore.getReplyBinding(ilinkBotId, messageKey)
      if (!binding || binding.externalId !== externalId || binding.userId !== userId) {
        continue
      }
      if (this.now() - binding.boundAt > WEIXIN_REPLY_CONTEXT_TTL_MS) {
        sawExpired = true
        continue
      }
      return { messageKey, binding }
    }
    return { problem: sawExpired ? WEIXIN_REPLY_CONTEXT_STALE : WEIXIN_REPLY_CONTEXT_MISSING }
  }

  private async drainAnswer(
    group: JournalConnectorReplyRow[],
    answerKey: string,
    posted: Set<string>
  ): Promise<boolean> {
    const first = group[0]!
    const { ilinkBotId, stateStore } = this.params
    // A batch answers the earliest message it took; a single answer takes its own message.
    const answered = parseWeixinDeliveryId(first.fill?.answerDeliveryId ?? first.deliveryId)
    const target = parseWeixinConversationExternalId(first.conversation.externalId)
    if (!target || target.ilinkBotId !== ilinkBotId) {
      this.params.onProblem?.(WEIXIN_REPLY_CONTEXT_MISSING)
      await this.ack(group)
      return true
    }
    const resolved = this.resolveContext(
      group,
      answered,
      first.conversation.externalId,
      target.userId
    )
    if ('problem' in resolved) {
      // Retire only the message whose context cannot answer; its neighbours keep theirs.
      if (answered) {
        await stateStore.dropBinding(ilinkBotId, answered.messageKey).catch(() => undefined)
      }
      this.params.onProblem?.(resolved.problem)
      await this.ack(group)
      return true
    }
    const { messageKey, binding } = resolved
    const fill = first.fill
    const text = fill ? weixinAnswerText(fill, this.params.getBot()?.name ?? 'Orca') : null
    if (text) {
      try {
        for (const chunk of chunkText(text)) {
          await this.params.client.sendTextMessage({
            toUserId: binding.userId,
            contextToken: binding.contextToken,
            text: chunk
          })
        }
      } catch (error) {
        if (error instanceof WeixinApiError && error.kind === 'unauthorized') {
          // The whole sign-in is refused: every context it held is spent.
          await stateStore.dropBindingsForAccount(ilinkBotId).catch(() => undefined)
          this.params.onProblem?.(WEIXIN_REPLY_CONTEXT_STALE)
          await this.ack(group)
          return true
        }
        if (error instanceof WeixinApiError && error.kind === 'business') {
          // This message's context was refused; the same conversation's newer ones still stand.
          await stateStore.dropBinding(ilinkBotId, messageKey).catch(() => undefined)
          this.params.onProblem?.(WEIXIN_REPLY_CONTEXT_STALE)
          await this.ack(group)
          return true
        }
        // Network, timeout or an HTTP status the API refused: the rows stay owed and tried again.
        console.warn('[weixin-reply-drain] answer send failed; the answer stays owed', {
          kind: error instanceof WeixinApiError ? error.kind : 'unknown',
          status: error instanceof WeixinApiError ? error.httpStatus : undefined,
          message: error instanceof Error ? error.message : String(error)
        })
        return false
      }
    }
    await this.ack(group)
    if (text) {
      posted.add(answerKey)
      this.params.onDelivered?.()
    }
    return true
  }
}
