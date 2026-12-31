import { dirname } from 'node:path'
import { readRecord, readString } from '../../../codex/app-server/codex-item-field-readers'
import {
  viewedImageCopyName,
  viewedImageFile,
  viewedImageScope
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
  const bytes = Buffer.from(encoded, 'base64')
  // Decoding drops invalid characters; a regex over a large picture stalls the main process.
  if (bytes.length !== Buffer.byteLength(encoded, 'base64') || encoded.length % 4 === 1) {
    return null
  }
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

type SaveViewedImages = (
  ids: readonly string[],
  output: unknown,
  findImage: (id: string) => NativeChatImageRefBlock | undefined
) => void

/** Direct `view_image` calls name the view by their own `call_id`, including parallel batches. */
function createDirectViewedImageRecovery(save: SaveViewedImages) {
  const calls = new Map<string, { turn: string; viewed: boolean }>()
  return {
    get active() {
      return calls.size > 0
    },
    clear: () => calls.clear(),
    handle(
      record: Record<string, unknown>,
      payload: Record<string, unknown>,
      call: string | null,
      findImage: (id: string) => NativeChatImageRefBlock | undefined
    ): boolean {
      if (record.type === 'response_item' && payload.type === 'function_call') {
        const turn = readString(
          readRecord(payload.internal_chat_message_metadata_passthrough),
          'turn_id'
        )
        if (call && turn && payload.name === 'view_image' && (calls.has(call) || calls.size < 32)) {
          calls.set(call, { turn, viewed: false })
        }
        return true
      }
      if (record.type === 'event_msg' && payload.type === 'item_completed') {
        const item = readRecord(payload.item)
        const id = readString(item, 'id')
        const view = item.type === 'ImageView' && id ? calls.get(id) : undefined
        if (view && payload.turn_id === view.turn) {
          view.viewed = true
          return true
        }
        return false
      }
      if (record.type === 'response_item' && payload.type === 'function_call_output') {
        const view = call ? calls.get(call) : undefined
        if (call && view) {
          calls.delete(call)
          if (view.viewed) {
            save([call], payload.output, findImage)
          }
        }
        return true
      }
      return false
    }
  }
}

// Only completed views matched to their own exec group or direct view_image call and result.
export function createCodexViewedImageRecovery(sessionId: string) {
  let remaining = LOCAL_PREVIEWABLE_BINARY_MAX_BYTES
  let pending: { call: string; turn: string; ids: string[] } | undefined
  const direct = createDirectViewedImageRecovery((ids, output, findImage) =>
    save(ids, output, findImage, true)
  )
  return (
    record: Record<string, unknown> | null,
    findImage: (id: string) => NativeChatImageRefBlock | undefined
  ) => {
    if (!remaining || record?.type === 'token_usage_record') {
      return
    }
    if (!record) {
      pending = undefined
      direct.clear()
      return
    }
    if (!pending && !direct.active && record.type !== 'response_item') {
      return
    }
    const payload = readRecord(record.payload)
    const call = readString(payload, 'call_id')
    if (!pending && direct.handle(record, payload, call, findImage)) {
      return
    }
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
      record?.type !== 'response_item' ||
      payload.type !== 'custom_tool_call_output' ||
      call !== group.call
    ) {
      return
    }
    save(group.ids, payload.output, findImage)
  }

  function save(
    ids: readonly string[],
    output: unknown,
    findImage: (id: string) => NativeChatImageRefBlock | undefined,
    temporaryOnly = false
  ) {
    if (!ids.length || !Array.isArray(output)) {
      return
    }
    const images = output.map(readRecord).filter((part) => part.type === 'input_image')
    const store = images.length === ids.length ? getAgentSessionAttachmentStore() : undefined
    if (!store) {
      return
    }
    ids.forEach((key, index) => {
      const block = findImage(key)
      const path = block?.path && viewedImageFile(block.path)
      if (!block || !path) {
        return
      }
      // A project file keeps its own path, so it still opens and matches Codex history.
      if (temporaryOnly && !viewedImageScope(dirname(store.rootDir), sessionId, path)) {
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
