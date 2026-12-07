// What notes media this window holds at once, in encoded bytes: the clean video frames viewers keep
// and the marked images a hand-off has drawn and not yet attached. One ledger for both, so a viewer
// full of frames and a hand-off drawing eight images can't each stay inside a budget of their own
// while together going past what the window should hold.

import { GENERATED_NOTE_IMAGE_MAX_BYTES } from '../../../../../../shared/native-chat/media-notes/generated-note-image'
import { NATIVE_CHAT_NOTE_MAX_FRAMES } from './native-chat-media-notes'

/** Clean frames kept by every open viewer in this window, together. */
export const NATIVE_CHAT_MEDIA_FRAMES_MAX_BYTES = 48 * 1024 * 1024
/** One message's marked images, drawn ahead of the first attach. */
export const NATIVE_CHAT_MEDIA_PREPARED_MAX_BYTES =
  NATIVE_CHAT_NOTE_MAX_FRAMES * GENERATED_NOTE_IMAGE_MAX_BYTES
/** The whole ledger: kept frames and one hand-off's prepared images. */
export const NATIVE_CHAT_MEDIA_LEDGER_MAX_BYTES =
  NATIVE_CHAT_MEDIA_FRAMES_MAX_BYTES + NATIVE_CHAT_MEDIA_PREPARED_MAX_BYTES

export type NativeChatMediaLedgerKind = 'frames' | 'prepared'

const limits: Record<NativeChatMediaLedgerKind, number> = {
  frames: NATIVE_CHAT_MEDIA_FRAMES_MAX_BYTES,
  prepared: NATIVE_CHAT_MEDIA_PREPARED_MAX_BYTES
}
const held: Record<NativeChatMediaLedgerKind, number> = { frames: 0, prepared: 0 }

/** Takes `bytes` from the ledger for `kind`; returns the release (safe to call twice), or null,
 *  taking nothing, when that would go past the kind's share. */
export function reserveNativeChatMediaBytes(
  kind: NativeChatMediaLedgerKind,
  bytes: number
): (() => void) | null {
  if (held[kind] + bytes > limits[kind]) {
    return null
  }
  held[kind] += bytes
  let released = false
  return () => {
    if (!released) {
      released = true
      held[kind] -= bytes
    }
  }
}

/** Bytes held now, by kind and in all. */
export function nativeChatMediaBytesHeld(): { frames: number; prepared: number; total: number } {
  return { ...held, total: held.frames + held.prepared }
}
