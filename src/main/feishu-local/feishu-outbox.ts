import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { outcomeSentence } from '../connector-cloud/connector-reply-outcome-sentence'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { dmKey, groupKey, type Binding } from './feishu-binding'
import type { FeishuGroupRoute } from './feishu-message'
import type { FeishuTransport } from './feishu-transport'
import { FeishuReplyTargetGone, FeishuUploadPermissionError } from './feishu-transport'
import { removeFeishuAckReaction } from './feishu-reactions'
import { replyFeishu, finalFeishuMessage } from './feishu-replies'
import { chunkText, stripAnsi } from './feishu-reply-text'
import type { FeishuStore } from './feishu-store-ops'

class PostWindowClosed extends Error {}
class DeliveryPaused extends Error {}
type Reply = NonNullable<JournalConnectorReplyRow['fill']>

/** Only the delivery named by the native turn's stamps owns the answer. */
export async function drainFeishuOutbox(
  api: Pick<FeishuTransport, 'reply' | 'upload' | 'removeReaction'>,
  journal: Pick<ConnectorReplyJournal, 'readOwed' | 'sent'>,
  inbox: FeishuStore,
  b: Binding,
  signal: AbortSignal,
  active: () => boolean,
  changed: () => void
): Promise<void> {
  if (!b.chat) {
    return
  }
  const post = async (
    mid: string,
    fill: Reply,
    firstPost: number | null,
    chat: string,
    group?: FeishuGroupRoute
  ) => {
    let start = firstPost
    const requireSendWindow = () => {
      if (!active()) {
        throw new DeliveryPaused()
      }
      const now = Date.now()
      if (start !== null && (now < start || now - start >= 55 * 60_000)) {
        throw new PostWindowClosed()
      }
    }
    const reply = async (
      message: Parameters<typeof replyFeishu>[4],
      part: 'file' | 'final',
      partIndex = 0,
      partCount = 1
    ) => {
      requireSendWindow()
      if (start === null) {
        start = await inbox.postWindowStart(b.account, mid, Date.now())
        if (start === null) {
          throw new PostWindowClosed()
        }
      }
      requireSendWindow()
      await replyFeishu(api, b.account, mid, chat, message, part, group, partIndex, partCount)
    }
    const artifact =
      !group && (fill.outcome === 'answered' || fill.outcome === 'no_answer')
        ? await inbox.artifact(b.account, mid)
        : undefined
    if (artifact?.posted && fill.outcome === 'no_answer') {
      return
    }
    requireSendWindow()
    if (artifact) {
      if (!artifact.posted) {
        let key = artifact.key
        if (!key) {
          requireSendWindow()
          if (!artifact.bytes) {
            throw new Error('File content is unavailable')
          }
          key = await api.upload(artifact.name, artifact.bytes)
          await inbox.uploaded(b.account, mid, key)
        }
        await reply({ type: 'file', content: { file_key: key } }, 'file')
        await inbox.filePosted(b.account, mid)
      }
      if (fill.outcome === 'no_answer') {
        return
      }
    }
    const prose = stripAnsi(fill.prose ?? '')
    const text = prose.trim() ? prose : outcomeSentence(fill.outcome, 'Orca', fill.toolsRan)
    const chunks = chunkText(text)
    for (const [index, chunk] of chunks.entries()) {
      await reply(
        group ? { type: 'text', content: { text: chunk } } : finalFeishuMessage(chunk),
        'final',
        index,
        chunks.length
      )
    }
  }
  const settle = async (mid: string, fill: Reply, chat: string, group?: FeishuGroupRoute) => {
    const state = await inbox.replyState(b.account, mid)
    if (state && !state.done) {
      let review = state.review
      // Silent rows settle without a post: a deliberate quiet, an answer shared with an earlier turn, or a
      // delivery a person's Stop already covered.
      const silent =
        fill.outcome === 'quiet' ||
        fill.outcome === 'unattributed' ||
        fill.outcome === 'stop_covered'
      if (!review && fill.answerDeliveryId === mid && !silent) {
        try {
          await post(mid, fill, state.firstPost, chat, group)
        } catch (error) {
          if (!(error instanceof PostWindowClosed || error instanceof FeishuReplyTargetGone)) {
            throw error
          }
          review = true
        }
      }
      if (await inbox.finishReply(b.account, mid, review)) {
        changed()
      }
    }
    await removeFeishuAckReaction(api, inbox, b.account, mid)
    await journal.sent([{ account: b.account, deliveryId: mid }])
  }
  // Why: a revoked sender/chat must not leave its owed answer unreadable forever; drop it unposted.
  const dismiss = async (mid: string): Promise<void> => {
    const state = await inbox.replyState(b.account, mid)
    if (state && !state.done) {
      await inbox.finishReply(b.account, mid, false)
    }
    await journal.sent([{ account: b.account, deliveryId: mid }])
  }
  let after: string | null = null
  let retry = false
  let uploadDenied = false
  do {
    const rows = await journal.readOwed(b.account, after, 32)
    for (const row of rows) {
      after = row.deliveryId
      if (!active()) {
        return
      }
      const { deliveryId, fill } = row
      if (!fill || row.account !== b.account) {
        continue
      }
      try {
        if (
          row.conversation.source !== 'feishu-local' &&
          row.conversation.source !== 'feishu-group'
        ) {
          continue
        }
        const group = await inbox.groupRoute(b.account, deliveryId)
        const dm = group ? undefined : await inbox.dmRoute(b.account, deliveryId)
        const dmChat = dm?.chatId ?? b.chat
        const dmSender = dm?.sender ?? b.owner
        if (
          !group &&
          row.conversation.source === 'feishu-local' &&
          row.conversation.externalId === dmKey(b, dm).externalId
        ) {
          await (dmSender === b.owner || Boolean(dm && b.dmAllowlist.includes(dm.sender))
            ? settle(deliveryId, fill, dmChat)
            : dismiss(deliveryId))
        } else if (
          row.conversation.source === 'feishu-group' &&
          b.profile === null &&
          group &&
          groupKey(b, group).externalId === row.conversation.externalId
        ) {
          await (b.group &&
          b.group.chatIds.includes(group.chatId) &&
          b.group.senders.includes(group.sender)
            ? settle(deliveryId, fill, group.chatId, group)
            : dismiss(deliveryId))
        }
      } catch (error) {
        if (error instanceof DeliveryPaused || !active()) {
          return
        }
        uploadDenied ||= error instanceof FeishuUploadPermissionError
        retry = true
      }
    }
    if (rows.length < 32) {
      break
    }
  } while (!signal.aborted)
  if (uploadDenied) {
    throw new FeishuUploadPermissionError()
  }
  if (retry) {
    throw new Error('Some Feishu replies need another attempt')
  }
}
