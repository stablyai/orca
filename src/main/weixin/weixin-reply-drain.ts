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
import type { WeixinStateStore } from './weixin-state-store'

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
      for (const group of groups.values()) {
        if (!(await this.drainAnswer(group))) {
          return false
        }
      }
      if (page.length < PAGE_ROWS) {
        return true
      }
    }
  }

  private async drainAnswer(group: JournalConnectorReplyRow[]): Promise<boolean> {
    const first = group[0]!
    const { journal, stateStore, ilinkBotId } = this.params
    const ack = () =>
      journal.sent(group.map((r) => ({ account: r.account, deliveryId: r.deliveryId })))
    // A batch answers the earliest message it took; a single answer takes its own message.
    const answered = parseWeixinDeliveryId(first.fill?.answerDeliveryId ?? first.deliveryId)
    const binding = answered ? stateStore.getReplyBinding(ilinkBotId, answered.messageKey) : null
    const target = parseWeixinConversationExternalId(first.conversation.externalId)
    const matches =
      answered !== null &&
      target !== null &&
      answered.ilinkBotId === ilinkBotId &&
      binding !== null &&
      binding.externalId === first.conversation.externalId &&
      target.ilinkBotId === ilinkBotId &&
      target.userId === binding.userId
    if (!matches || !binding) {
      // No context for this exact message: never answered out of another message's or the newest.
      this.params.onProblem?.(WEIXIN_REPLY_CONTEXT_MISSING)
      await ack().catch(() => undefined)
      return true
    }
    if (this.now() - binding.boundAt > WEIXIN_REPLY_CONTEXT_TTL_MS) {
      await stateStore.dropBindingsForConversation(ilinkBotId, binding.externalId)
      this.params.onProblem?.(WEIXIN_REPLY_CONTEXT_STALE)
      await ack().catch(() => undefined)
      return true
    }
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
        if (
          error instanceof WeixinApiError &&
          (error.kind === 'unauthorized' || error.kind === 'business')
        ) {
          // The token was refused: retire the conversation's contexts, so nothing else is posted.
          await stateStore.dropBindingsForConversation(ilinkBotId, binding.externalId)
          this.params.onProblem?.(WEIXIN_REPLY_CONTEXT_STALE)
          await ack().catch(() => undefined)
          return true
        }
        // Network or timeout: the rows stay owed and are tried again.
        return false
      }
    }
    await ack().catch(() => undefined)
    if (text) {
      this.params.onDelivered?.()
    }
    return true
  }
}
