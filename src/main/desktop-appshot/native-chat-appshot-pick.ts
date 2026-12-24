import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { NativeChatAppshotPayload } from '../../shared/native-chat/appshot/native-chat-appshot'
import {
  AGENT_IMAGE_MAX_BYTES,
  AGENT_IMAGE_MAX_LONG_EDGE
} from '../../shared/clipboard/clipboard-image'

/** The helper draws a window within the limits a chat image is saved under (`DesktopCrop`). */
const MAX_PNG_BASE64 = Math.ceil(AGENT_IMAGE_MAX_BYTES / 3) * 4

const appshotPickResult = lazyZodSchema(() =>
  z.union([
    z.strictObject({ kind: z.literal('cancelled') }),
    z.strictObject({
      kind: z.literal('image'),
      png: z.string().min(1).max(MAX_PNG_BASE64),
      width: z.number().int().positive().max(AGENT_IMAGE_MAX_LONG_EDGE),
      height: z.number().int().positive().max(AGENT_IMAGE_MAX_LONG_EDGE)
    })
  ])
)

/** The helper's window pick as a chat payload, or null when the person cancelled. Anything else
 *  (text picks, malformed or oversized images) throws and is never attached. */
export function nativeChatAppshotPayloadFromPick(raw: unknown): NativeChatAppshotPayload | null {
  const parsed = appshotPickResult.parse(raw)
  if (parsed.kind === 'cancelled') {
    return null
  }
  const png = new Uint8Array(Buffer.from(parsed.png, 'base64'))
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (png.length < signature.length || signature.some((byte, index) => png[index] !== byte)) {
    throw new Error('Appshot was not a PNG')
  }
  return { kind: 'image', png, width: parsed.width, height: parsed.height }
}
