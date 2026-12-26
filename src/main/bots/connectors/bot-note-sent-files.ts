import { botSentFilesBody, type BotSentFiles } from '../../../shared/bots/connectors/bot-sent-files'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { copyLocalAttachmentToStore } from '../chats/bot-attachment-images'
import { writeInChatThrough, type ChatStatusLineHost } from '../chats/bot-chat-status-line'

type SentFile = { path: string; name: string }

/** Shows files already sent to the chat app in the assistant's own chat, from copies the chat owns. */
export async function noteSentFiles(
  host: ChatStatusLineHost,
  sessionId: string,
  sent: { replyId: string; text?: string; files: readonly SentFile[] }
): Promise<boolean> {
  const store = getAgentSessionAttachmentStore()
  const files: BotSentFiles['files'] = []
  // One at a time: ten 50 MB copies at once would crowd out the chat's own writes.
  for (const { path, name } of sent.files) {
    const copy = store
      ? await copyLocalAttachmentToStore(
          store,
          path,
          () => new Error('not_kept'),
          true,
          name
        ).catch(() => undefined)
      : undefined
    files.push({ name, ...(copy ? { path: copy } : {}) })
  }
  const body = botSentFilesBody({ ...(sent.text ? { words: sent.text } : {}), files })
  return writeInChatThrough(host, sessionId, body, 'sent-files:', sent.replyId)
}
