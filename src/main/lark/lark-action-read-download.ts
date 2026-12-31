// On-demand file download handler for `orca lark read <messageRef> --download <fileKey>`.
import type { ConnectorActionResponse } from '#shared/connector-action-contract'
import {
  classifyDownloadedAttachment,
  MAX_INBOUND_FILE_BYTES
} from '../external-conversations/connector-inbound-attachments'
import { abortedLocalAction, type LocalActionContext } from '../local-connectors/chat-actions'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { mapLarkActionError, type ParsedLarkRef } from './lark-action-refs'
import {
  canIncludeLarkMessageAttachments,
  listLarkMessageAttachments,
  mapLarkDownloadError
} from './lark-attachments'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'

const refuse = (refusal: string, message: string): ConnectorActionResponse => ({
  ok: false,
  refusal,
  message
})

export async function handleLarkReadDownload(
  client: LarkRestClient,
  ownerOpenId: string | undefined,
  dest: ParsedLarkRef,
  label: string,
  fileKey: string,
  context: LocalActionContext,
  /** The refusal for reading the message where Lark says it is, or null. */
  readRefusal: (message: LarkListedMessage) => Promise<ConnectorActionResponse | null>
): Promise<ConnectorActionResponse> {
  if (dest.kind !== 'message') {
    return refuse(
      'invalid_args',
      'Pass a Feishu / Lark message ref from `orca lark read` or topic history to --download.'
    )
  }
  const items = await client.getMessage(dest.messageId)
  const msg = items.find((m) => m.messageId === dest.messageId) ?? items[0]
  if (
    !msg ||
    msg.deleted ||
    msg.chatId !== dest.chatId ||
    (dest.threadId && msg.threadId && msg.threadId !== dest.threadId)
  ) {
    return refuse('not_found', "Couldn't find that Feishu / Lark message.")
  }
  const refusal = await readRefusal(msg)
  if (refusal) {
    return refusal
  }
  if (
    !canIncludeLarkMessageAttachments(msg, {
      bot: context.bot,
      appId: dest.appId,
      ownerOpenId,
      chatId: msg.chatId
    })
  ) {
    return refuse(
      'not_allowed',
      'Only files from senders allowed to ask this bot can be downloaded.'
    )
  }
  const item = listLarkMessageAttachments(msg.msgType, msg.bodyContent ?? '').find(
    (entry) => entry.kind !== 'unsupported' && entry.key === fileKey
  )
  if (!item) {
    return refuse('not_found', `Couldn't find file ${fileKey} on that Feishu / Lark message.`)
  }
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    return refuse('unavailable', "Orca's attachment store isn't ready; couldn't save that file.")
  }
  let downloaded: { bytes: Buffer; contentType?: string }
  try {
    downloaded = await client.downloadMessageResource({
      messageId: dest.messageId,
      fileKey: item.key,
      type: item.kind === 'image' ? 'image' : 'file',
      maxBytes: MAX_INBOUND_FILE_BYTES,
      signal: context.signal
    })
  } catch (error) {
    const mapped = mapLarkDownloadError(error)
    if (mapped.kind === 'too_large') {
      return refuse('too_large', 'That Feishu / Lark file is over the 20 MB download limit.')
    }
    if (mapped.kind === 'permission') {
      return refuse(
        'needs_approval',
        'Downloading files from Feishu / Lark needs the im:resource permission. Ask your owner to approve it in Feishu / Lark settings.'
      )
    }
    return mapLarkActionError(error, { verb: 'read', label })
  }
  const { bytes, contentType } = downloaded
  if (bytes.byteLength === 0) {
    return refuse('failed', 'That Feishu / Lark file is empty.')
  }
  const aborted = abortedLocalAction(context.signal, 'Nothing downloaded.')
  if (aborted) {
    return aborted
  }
  const { fileName: name, mimeType: type } = classifyDownloadedAttachment(item, bytes, contentType)
  const filePath = await store.storeFile(name, bytes)
  return {
    ok: true,
    result: {
      download: { id: item.key, name, ...(type ? { type } : {}), size: bytes.byteLength, filePath }
    }
  }
}
