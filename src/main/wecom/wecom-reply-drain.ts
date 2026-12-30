// Drains a WeCom bot's owed replies: every page, one message per answer, left owed on a failure.
import { WECOM_LIMITS, wecomReplyAccount } from '#shared/connector-bot-wecom-contract'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { localReplyText } from '../external-conversations/local-connector-replies'
import { dropStaleBindingReplies } from '../local-connectors/disconnect-replies'
import type { WeComStateStore } from './wecom-state-store'

const PAGE_ROWS = 50

export type DrainWecomOutboxParams = {
  journal: ConnectorReplyJournal
  wecomBotId: string
  stateStore: WeComStateStore
  botName: string
  installationId?: string
  /** False once this bot's connection was replaced, so its rows wait for the new one. */
  isCurrent: () => boolean
  /** An answer this host stopped trying; it stays owed and is never claimed as sent. */
  isAbandoned: (answerKey: string) => boolean
  onFailure: (answerKey: string) => void
  /**
   * Sends one answer to its conversation; false when WeCom can take no more there today. Throws
   * when the platform refused or the socket went away.
   */
  deliver: (externalId: string, text: string, answerKey: string) => Promise<boolean>
  now: () => number
}

/** WeCom takes a proactive message for a day after the chat's last one. */
export const wecomAsyncWindowOpen = (
  stateStore: WeComStateStore,
  wecomBotId: string,
  externalId: string,
  now: number
): boolean => {
  const place = stateStore.findPlace(wecomBotId, externalId)
  return place !== null && now - place.updatedAt <= WECOM_LIMITS.asyncWindowMs
}

/** The external ids whose answers were sent; false in place of the set when a failure stopped it. */
export async function drainWecomOutbox(p: DrainWecomOutboxParams): Promise<Set<string> | false> {
  const delivered = new Set<string>()
  const account = wecomReplyAccount(p.wecomBotId)
  const ack = (ids: string[]) => p.journal.sent(ids.map((deliveryId) => ({ account, deliveryId })))
  let after: string | null = null
  for (;;) {
    let page: JournalConnectorReplyRow[]
    try {
      page = await p.journal.readOwed(account, after, PAGE_ROWS)
    } catch {
      return false
    }
    const pageLength = page.length
    after = page.at(-1)?.deliveryId ?? after
    const filtered = await dropStaleBindingReplies(p.journal, page, p.installationId, p.isCurrent)
    if (!filtered) {
      return false
    }
    const groups = new Map<string, JournalConnectorReplyRow[]>()
    for (const row of filtered) {
      const key = `${row.conversation.externalId}\0${row.fill?.answerDeliveryId ?? ''}`
      groups.set(key, [...(groups.get(key) ?? []), row])
    }
    for (const [answerKey, group] of groups) {
      if (!p.isCurrent()) {
        return false
      }
      const first = group[0]!
      const externalId = first.conversation.externalId
      const ids = group.map((row) => row.deliveryId)
      if (p.isAbandoned(answerKey)) {
        continue
      }
      const text = first.fill ? localReplyText(first.fill, p.botName) : null
      try {
        if (text ? await p.deliver(externalId, text, answerKey) : true) {
          await ack(ids)
          // A silent outcome owes the conversation no answer; its stream must still be ended.
          if (text) {
            delivered.add(externalId)
          }
        } else {
          // The day passed: WeCom would refuse it, and keeping it would refuse every later answer.
          await ack(ids)
        }
      } catch {
        p.onFailure(answerKey)
        return false
      }
    }
    if (pageLength < PAGE_ROWS) {
      return delivered
    }
  }
}
