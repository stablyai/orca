import { copyFile, stat } from 'node:fs/promises'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '#shared/agent-session/agent-session-attachments'
import {
  BOT_SENT_FILES_FRAME_KIND,
  botSentFilesText,
  type BotSentFiles
} from '#shared/bots/connectors/bot-sent-files'
import type { AgentJournalPlainStatusItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import { boundPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { BotAttachmentStore } from '../chats/bot-attachment-images'
import { writeInChatThrough, type ChatStatusLineHost } from '../chats/bot-chat-status-line'

// Cut short, the list can't be read back; long names of a reply's most files stay well inside this.
const SENT_FILES_FRAME_LIMITS = { inlineHeadBytes: 128 * 1024 }

type SentFile = { path: string; name: string }

/** Always a new copy, even of a stored file: sharing another chat's would open it to this chat's readers. */
async function ownCopy(
  store: BotAttachmentStore,
  path: string,
  name: string
): Promise<string | null> {
  const info = await stat(path)
  return info.isFile() && info.size <= AGENT_SESSION_ATTACHMENT_MAX_BYTES
    ? store.storeWith(name, (part) => copyFile(path, part))
    : null
}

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
    const copy = store ? await ownCopy(store, path, name).catch(() => null) : null
    files.push({ name, ...(copy ? { path: copy } : {}) })
  }
  const words = sent.text ? { words: sent.text } : {}
  // Older builds refuse a chat with a field they don't know, so the files ride in a frame they keep.
  const body: AgentJournalPlainStatusItem = {
    kind: 'status',
    text: botSentFilesText({ ...words, files }),
    presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
    providerFrame: {
      provider: 'orca',
      kind: BOT_SENT_FILES_FRAME_KIND,
      payload: boundPayload(JSON.stringify(files), SENT_FILES_FRAME_LIMITS)
    }
  }
  return writeInChatThrough(host, sessionId, body, 'sent-files:', sent.replyId)
}
