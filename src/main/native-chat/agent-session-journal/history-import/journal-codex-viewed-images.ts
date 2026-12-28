import { readRecord, readString } from '../../../codex/app-server/codex-item-field-readers'
import {
  viewedImageCopyName,
  viewedImageFile
} from '../../../codex/structured/items/codex-viewed-image-source'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import { assertRasterImagePreviewWithinLimits } from '#shared/file-preview/raster-image-preview-limits'
import { getAgentSessionAttachmentStore } from '../../agent-session-attachments/agent-session-attachment-store-registry'
import { LOCAL_PREVIEWABLE_BINARY_MAX_BYTES } from '../../../runtime/files/file-preview-budget'
import type { NativeChatImageRefBlock } from '#shared/native-chat/native-chat-types'

function readPicture(url: unknown) {
  if (typeof url !== 'string' || url.length > LOCAL_PREVIEWABLE_BINARY_MAX_BYTES * 2) {
    return null
  }
  const prefix = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(url)
  if (!prefix) {
    return null
  }
  const encoded = url.slice(prefix[0].length)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1) {
    return null
  }
  const bytes = Buffer.from(encoded, 'base64')
  const signature = detectImageFileSignature(bytes)
  if (!signature || signature.mimeType !== prefix[1]) {
    return null
  }
  try {
    assertRasterImagePreviewWithinLimits(bytes, signature.mimeType)
    return { bytes, extension: `.${signature.extension}` }
  } catch {
    return null
  }
}

// Only a contiguous group of completed views bracketed by its own exec call and result.
export function createCodexViewedImageRecovery() {
  let remaining = LOCAL_PREVIEWABLE_BINARY_MAX_BYTES
  let pending: { call: string; turn: string; ids: string[] } | undefined
  return (
    record: Record<string, unknown> | null,
    findImage: (id: string) => NativeChatImageRefBlock | undefined
  ) => {
    if (!remaining || record?.type === 'token_usage_record') {
      return
    }
    if (!pending && record?.type !== 'response_item') {
      return
    }
    const payload = readRecord(record?.payload)
    const call = readString(payload, 'call_id')
    if (record?.type === 'response_item' && payload.type === 'custom_tool_call') {
      const turn = readString(
        readRecord(payload.internal_chat_message_metadata_passthrough),
        'turn_id'
      )
      pending = call && turn && payload.name === 'exec' ? { call, turn, ids: [] } : undefined
      return
    }
    if (!pending) {
      return
    }
    const item = readRecord(payload.item)
    const id = readString(item, 'id')
    if (
      record?.type === 'event_msg' &&
      payload.type === 'item_completed' &&
      payload.turn_id === pending.turn &&
      item.type === 'ImageView' &&
      id?.startsWith('exec-') &&
      pending.ids.length < 32 &&
      !pending.ids.includes(id)
    ) {
      pending.ids.push(id)
      return
    }
    const group = pending
    pending = undefined
    if (
      !group.ids.length ||
      record?.type !== 'response_item' ||
      payload.type !== 'custom_tool_call_output' ||
      call !== group.call ||
      !Array.isArray(payload.output)
    ) {
      return
    }
    const store = getAgentSessionAttachmentStore()
    if (!store) {
      return
    }
    const images = payload.output.map(readRecord).filter((part) => part.type === 'input_image')
    if (images.length !== group.ids.length) {
      return
    }
    group.ids.forEach((key, index) => {
      const block = findImage(key)
      const path = block?.path && viewedImageFile(block.path)
      if (!block || !path) {
        return
      }
      const picture = readPicture(images[index]?.image_url)
      if (!picture || picture.bytes.length > remaining) {
        return
      }
      remaining -= picture.bytes.length
      block.path = store.storeContent(
        picture.bytes,
        picture.extension,
        viewedImageCopyName(path),
        true
      )
    })
  }
}
