import { encodeBase64Bytes } from '@/lib/base64-bytes'
import { AGENT_SESSION_ATTACHMENT_CHUNK_BYTES } from '../../../../shared/agent-session/agent-session-attachments'
import {
  uploadAgentSessionAttachment,
  type AgentSessionAttachmentCall
} from '../../../../shared/agent-session/agent-session-attachment-upload'

export function uploadBrowserAgentSessionAttachment(
  call: AgentSessionAttachmentCall,
  sessionId: string,
  name: string,
  file: Blob,
  preparedForPath?: string
) {
  return uploadAgentSessionAttachment(
    call,
    sessionId,
    { name, byteLength: file.size, preparedForPath },
    async (append) => {
      let offset = 0
      do {
        const slice = file.slice(offset, offset + AGENT_SESSION_ATTACHMENT_CHUNK_BYTES)
        await append(encodeBase64Bytes(new Uint8Array(await slice.arrayBuffer())), offset)
        offset += AGENT_SESSION_ATTACHMENT_CHUNK_BYTES
      } while (offset < file.size)
    }
  )
}
