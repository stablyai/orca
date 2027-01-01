// What a sent chat file says about the files after its rows. Read on main by the import and in a
// worker by the check, so it reaches nothing but this text.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { CHAT_MOVE_LIMIT } from '#shared/rpc-contract/chat-move/chat-move-params'
import {
  sanitizeAgentSessionAttachmentName,
  AGENT_SESSION_ATTACHMENTS_DIR_NAME
} from '#shared/agent-session/agent-session-attachments'
import { isNativeChatVisualFileName } from '#shared/native-chat/visuals/native-chat-visual-directive'
import { isLocalNativeChatVisualImagePath } from '#shared/native-chat/visuals/native-chat-visual-image-source'
import { isAgentSessionAttachmentUploadId } from '../../agent-session-attachments/agent-session-attachment-references'

const safeName = (name: string) => sanitizeAgentSessionAttachmentName(name) === name
const Entry = lazyZodSchema(() =>
  z.strictObject({
    uploadId: z.string().refine(isAgentSessionAttachmentUploadId).optional(),
    name: z.string(),
    size: z.number().int().min(0).max(CHAT_MOVE_LIMIT)
  })
)
export type Entry = z.infer<typeof Entry>
const Manifest = lazyZodSchema(() =>
  z.strictObject({
    root: z.string().endsWith(AGENT_SESSION_ATTACHMENTS_DIR_NAME),
    windows: z.boolean(),
    rowBytes: z.number().int().positive(),
    entries: z.array(Entry)
  })
)

export function check(value: unknown): asserts value {
  if (!value) {
    throw new Error('chat_move_invalid_file')
  }
}

/** What the other computer can store. The rest is left out, as a fork leaves out what it can't copy. */
export function fits(name: string, uploadId?: string) {
  const parts = name.split('/')
  return (
    parts.every(safeName) &&
    (uploadId
      ? parts.length === 1
      : isNativeChatVisualFileName(name) || isLocalNativeChatVisualImagePath(name))
  )
}

/** Where each file lies, once the index accounts for every byte up to itself. */
export function readMoveManifest(index: string, indexAt: number) {
  const { root, windows, rowBytes, entries } = Manifest.parse(JSON.parse(index))
  const names = new Map<string, string[]>()
  let offset = rowBytes
  const places = entries.map((entry) => {
    const { uploadId, name } = entry
    check(fits(name, uploadId))
    if (uploadId) {
      names.set(uploadId, [...(names.get(uploadId) ?? []), name])
    }
    const at = offset
    offset += entry.size
    return { ...entry, offset: at }
  })
  check(offset === indexAt)
  for (const list of names.values()) {
    list.sort((a, b) => b.length - a.length)
  }
  return { root, windows, rowBytes, names, places }
}
