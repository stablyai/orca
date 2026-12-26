// A Tidy-up's opening message is claimed like the owner's own send, so a chat line still naming a
// swept upload by its store path refuses the whole run (#56095). Only those references lose their
// store root and id; the file name they gave and every other character stay.
import { isAgentSessionAttachmentUploadStored } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  agentSessionAttachmentTextReferences,
  withoutAgentSessionAttachmentUploads
} from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { TidyUpChat } from './bot-memory-tidy-up'

const UPLOAD_CHECK_CONCURRENCY = 4

async function findExpiredUploads(
  root: string,
  referenced: ReadonlySet<string>
): Promise<Set<string>> {
  const expired = new Set<string>()
  if (referenced.size === 0) {
    return expired
  }
  const queue = Array.from(referenced)
  let next = 0
  const workers = Math.min(UPLOAD_CHECK_CONCURRENCY, queue.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < queue.length) {
        const uploadId = queue[next++]!
        if (!(await isAgentSessionAttachmentUploadStored(root, uploadId))) {
          expired.add(uploadId)
        }
      }
    })
  )
  return expired
}

/** `text` with each reference to an upload no longer in the store at `root` cut down to its file
 *  name, matched by the store's exact root as the claim reads it. */
export async function withoutExpiredAttachmentReferencesInText(
  root: string,
  text: string
): Promise<string> {
  const referenced = agentSessionAttachmentTextReferences(root, text)
  if (referenced.size === 0) {
    return text
  }
  const expired = await findExpiredUploads(root, referenced)
  return expired.size === 0 ? text : withoutAgentSessionAttachmentUploads(root, text, expired)
}

/** The chats with each reference to an upload no longer in the store at `root` cut down to its file
 *  name, matched by the store's exact root as the claim reads it. */
export async function withoutExpiredAttachmentReferences(
  root: string,
  chats: TidyUpChat[]
): Promise<TidyUpChat[]> {
  const referenced = new Set<string>()
  for (const { lines } of chats) {
    for (const { text } of lines) {
      for (const uploadId of agentSessionAttachmentTextReferences(root, text)) {
        referenced.add(uploadId)
      }
    }
  }
  const expired = await findExpiredUploads(root, referenced)
  if (expired.size === 0) {
    return chats
  }
  return chats.map((chat) => ({
    ...chat,
    lines: chat.lines.map((line) => ({
      ...line,
      text: withoutAgentSessionAttachmentUploads(root, line.text, expired)
    }))
  }))
}
