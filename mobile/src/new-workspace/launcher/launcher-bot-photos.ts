import * as z from 'zod'
import {
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES,
  base64DecodedByteLength
} from '../../../../src/shared/agent-session/agent-session-attachments'
import {
  AGENT_IMAGE_MAX_BYTES,
  AGENT_IMAGE_MAX_LONG_EDGE
} from '../../../../src/shared/clipboard/clipboard-image'
import { detectImageFileSignature } from '../../../../src/shared/file-content/image-file-signature'
import { decodeBase64Prefix } from '../../../../src/shared/file-preview/raster-image-base64-preview'
import { readRasterImageDimensions } from '../../../../src/shared/file-preview/raster-image-dimensions'
import { formatNativeChatFileReference } from '../../../../src/shared/native-chat/input/composer/agent-image-paste'

const filesSchema = z.array(
  z.object({
    name: z.string(),
    path: z.string().min(1),
    target: z.string(),
    /** Stored in this bot's chats and sent as an image; any other file is named in the text. */
    photo: z.object({ bot: z.string(), bytes: z.number() }).optional()
  })
)
export type LauncherFile = z.infer<typeof filesSchema>[number]

export function readLauncherFiles(saved: string): LauncherFile[] {
  try {
    return saved ? filesSchema.parse(JSON.parse(saved)) : []
  } catch {
    return []
  }
}

function exceededLimit(sizes: readonly number[]): 'count' | 'bytes' | null {
  return sizes.length > AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
    ? 'count'
    : sizes.reduce((sum, bytes) => sum + bytes, 0) > AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
      ? 'bytes'
      : null
}

const HEADER_MAX_BYTES = 256 * 1024

/** The size of a photo agents take unresized beside `held`, else null. Reads its header only: native screens can't decode. */
export function sendableLauncherPhotoBytes(
  base64: string,
  held: readonly LauncherFile[]
): number | null {
  const bytes = base64DecodedByteLength(base64)
  const sizes = held.flatMap(({ photo }) => photo?.bytes ?? [])
  if (bytes > AGENT_IMAGE_MAX_BYTES || exceededLimit([...sizes, bytes])) {
    return null
  }
  for (let probe = 64; probe <= HEADER_MAX_BYTES; probe *= 16) {
    const header = decodeBase64Prefix(base64, probe)
    const size = header && readRasterImageDimensions(header)
    if (header && size) {
      return detectImageFileSignature(header) &&
        Math.max(size.width, size.height) <= AGENT_IMAGE_MAX_LONG_EDGE
        ? bytes
        : null
    }
  }
  return null
}

/** What a draft sends to `recipient`, the picked bot's key. Another bot's photo is neither attached nor named. */
export function launcherMessage(
  files: readonly LauncherFile[],
  words: string,
  target: string,
  recipient: string | null
) {
  const sent = files.filter(
    ({ photo, target: on }) => !photo || (photo.bot === recipient && on === target)
  )
  const photos = sent.filter(({ photo }) => photo)
  const textWith = (named: readonly LauncherFile[]) =>
    [words.trim(), ...named.map(({ path }) => formatNativeChatFileReference(path))]
      .filter(Boolean)
      .join('\n')
  return {
    /** Every file named in the text, for agents that take no images. */
    prompt: textWith(sent),
    photos: {
      paths: photos.map(({ path }) => path),
      /** Built only on send: this runs on every keystroke. */
      text: () => textWith(sent.filter(({ photo }) => !photo))
    },
    otherBotPhotos: files.some(({ photo }) => photo && photo.bot !== recipient),
    overLimit: exceededLimit(photos.flatMap(({ photo }) => photo?.bytes ?? []))
  }
}
export type LauncherPhotos = ReturnType<typeof launcherMessage>['photos']
