// A Tidy-up's opening message is claimed like the owner's own send, so a chat line still naming a
// swept upload by its store path refuses the whole run (#56095). Only those references lose their
// store root and id; the file name they gave and every other character stay.
import { isAgentSessionAttachmentUploadStored } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  agentSessionAttachmentTextReferences,
  withoutAgentSessionAttachmentUploads
} from '../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { TidyUpChat } from './bot-memory-tidy-up'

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
  const expired = new Set<string>()
  await Promise.all(
    Array.from(referenced, async (uploadId) => {
      if (!(await isAgentSessionAttachmentUploadStored(root, uploadId))) {
        expired.add(uploadId)
      }
    })
  )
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
