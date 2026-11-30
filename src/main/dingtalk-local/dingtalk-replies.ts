import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { outcomeSentence } from '../connector-cloud/connector-reply-outcome-sentence'
import type { DingTalkInbox, DingTalkState } from './dingtalk-inbox'
import type { DingTalkOpenApi } from './dingtalk-openapi'

const MARKDOWN_CHARS = 4_000

/** Leave the bytes intact, preferring line breaks and keeping a UTF-16 pair together. */
export function splitDingTalkMarkdown(text: string): string[] {
  const parts: string[] = []
  let offset = 0
  while (offset < text.length) {
    let end = Math.min(text.length, offset + MARKDOWN_CHARS)
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end - 1)
      if (newline >= offset + MARKDOWN_CHARS / 2) {
        end = newline + 1
      } else {
        const next = text.charCodeAt(end)
        const previous = text.charCodeAt(end - 1)
        if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
          end--
        }
      }
    }
    parts.push(text.slice(offset, end))
    offset = end
  }
  return parts
}

type ReplyDelivery = {
  inbox: DingTalkInbox
  id: string
  api: DingTalkOpenApi
  signal: AbortSignal
  changed: () => void
}

export async function sendDingTalkReplies(
  { inbox, id, api, signal, changed }: ReplyDelivery,
  staffId: string,
  journal: ConnectorReplyJournal,
  account: string
): Promise<void> {
  const state = await inbox.read()
  if (state?.connectionId !== id || signal.aborted) {
    return
  }
  const update = (change: (current: DingTalkState) => DingTalkState) =>
    inbox.change((current) => (current?.connectionId === id ? change(current) : current))
  const saveProgress = async (replyProgress: DingTalkState['replyProgress']) => {
    const saved = await update((current) => ({ ...current, replyProgress }))
    if (saved?.connectionId !== id) {
      throw new Error('dingtalk_connection_unavailable')
    }
  }
  const interrupted =
    state.replyAttempt ??
    (state.replyProgress?.sending ? state.replyProgress.deliveryId : undefined)
  if (interrupted) {
    // batchSend has no idempotency key. An interrupted POST may have sent, so do not replay it.
    await update((current) => ({ ...current, replyNeedsReview: true }))
    await journal.sent([{ account, deliveryId: interrupted }])
    await update((current) => ({ ...current, replyAttempt: undefined, replyProgress: undefined }))
    changed()
  }
  const sendRow = async (row: JournalConnectorReplyRow, start: number) => {
    signal.throwIfAborted()
    const { fill, deliveryId } = row
    if (row.conversation.source !== 'dingtalk' || row.conversation.externalId !== id || !fill) {
      throw new Error('dingtalk_reply_wrong_conversation')
    }
    if (fill.outcome !== 'quiet' && fill.answerDeliveryId === deliveryId) {
      const text =
        fill.outcome === 'answered' && fill.prose
          ? fill.prose
          : outcomeSentence(fill.outcome, 'Orca', fill.toolsRan)
      const parts = splitDingTalkMarkdown(text)
      for (let nextPart = start; nextPart < parts.length; nextPart++) {
        await api.sendMarkdown(staffId, parts[nextPart], signal, {
          begin: () => saveProgress({ deliveryId, nextPart, sending: true }),
          rejected: () => saveProgress({ deliveryId, nextPart, sending: false })
        })
        // Save the confirmed prefix before another POST or retiring the journal row.
        await saveProgress({ deliveryId, nextPart: nextPart + 1, sending: false })
      }
    }
    await journal.sent([{ account, deliveryId }])
    await saveProgress(undefined)
  }

  const progress = !interrupted && state.replyProgress
  if (progress) {
    // Resume the saved reply before a newly filled row can replace its cursor.
    let after: string | null = null
    for (;;) {
      const rows = await journal.readOwed(account, after, 50)
      const resume = rows.find((row) => row.deliveryId === progress.deliveryId)
      if (resume) {
        await sendRow(resume, progress.nextPart)
        break
      }
      if (!rows.length) {
        await saveProgress(undefined)
        break
      }
      after = rows.at(-1)!.deliveryId
    }
  }

  for (;;) {
    signal.throwIfAborted()
    const rows = await journal.readOwed(account, null, 50)
    if (!rows.length) {
      return
    }
    for (const row of rows) {
      await sendRow(row, 0)
    }
  }
}
