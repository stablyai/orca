// Every way a picture comes in ends as one Blob: a PNG that already fits is stored as it is (so an APNG
// keeps its frames), and anything else is cropped square to a 512 px PNG.
import {
  BOT_AVATAR_SOURCE_TYPES,
  isBotAvatarImage,
  MAX_BOT_AVATAR_SOURCE_BYTES
} from '../../../../shared/bot-avatar'
import { BOT_AVATAR_TOO_SMALL } from '../../../../shared/bots/bot-avatar-square'
import { encodeBase64Bytes } from '../../lib/base64-bytes'
import { avatarPngFromIcns, hasIcnsMagic } from './bot-avatar-icns'
import { squareAvatarPng, unchangedAvatarPng } from './bot-avatar-upload'

/** Why a pasted or dropped picture was not used. */
export type BotAvatarIntakeError = 'too_big' | 'type' | 'too_small'

export class BotAvatarIntakeFailure extends Error {
  constructor(readonly error: BotAvatarIntakeError) {
    super(`bot_avatar_${error}`)
  }
}

/** The file chooser offers what the intake reads. */
export const BOT_AVATAR_ACCEPT = [...BOT_AVATAR_SOURCE_TYPES, '.icns'].join(',')

/** Image data is the picture; any other paste (a link, text) is left alone. */
export function pastedAvatarSource(data: DataTransfer | null): Blob | null {
  return Array.from(data?.files ?? []).find((file) => file.type.startsWith('image/')) ?? null
}

/** Whether a drag carries files; a link-only drag is not a picture. */
export function isAvatarDrag(types: readonly string[] | null | undefined): boolean {
  return types?.includes('Files') === true
}

/** A dropped file, refused later if it isn't an image. */
export function droppedAvatarSource(data: DataTransfer | null): Blob | null {
  const files = Array.from(data?.files ?? [])
  return files.find((entry) => entry.type.startsWith('image/')) ?? files[0] ?? null
}

/** `png` itself, base64, when it is already an upload-size square; null when it has to be drawn.
 *  Drawing an APNG keeps one frame, so a picture that needs no crop keeps its own bytes. */
export function unchangedBotAvatarPng(png: Uint8Array): string | null {
  return isBotAvatarImage(png) ? encodeBase64Bytes(png) : null
}

/** A square 512 px PNG (base64) from any image Blob, or a failure naming why not. */
export async function avatarPngFromBlob(blob: Blob): Promise<string> {
  if (blob.size > MAX_BOT_AVATAR_SOURCE_BYTES) {
    throw new BotAvatarIntakeFailure('too_big')
  }
  try {
    const source = BOT_AVATAR_SOURCE_TYPES.has(blob.type) ? blob : await icnsPngSource(blob)
    // Some drags carry no type; the decode decides for those.
    if (source.type && !BOT_AVATAR_SOURCE_TYPES.has(source.type)) {
      throw new Error('bot_avatar_type')
    }
    const unchanged = unchangedBotAvatarPng(new Uint8Array(await source.arrayBuffer()))
    return unchanged ? await unchangedAvatarPng(source, unchanged) : await squareAvatarPng(source)
  } catch (error) {
    const tooSmall = error instanceof Error && error.message === BOT_AVATAR_TOO_SMALL
    throw new BotAvatarIntakeFailure(tooSmall ? 'too_small' : 'type')
  }
}

// Browsers type .icns as image/icns, image/x-icns or nothing, so its bytes decide.
async function icnsPngSource(blob: Blob): Promise<Blob> {
  if (!hasIcnsMagic(new Uint8Array(await blob.slice(0, 4).arrayBuffer()))) {
    return blob
  }
  const png = avatarPngFromIcns(new Uint8Array(await blob.arrayBuffer()))
  if (!png) {
    throw new Error('bot_avatar_invalid')
  }
  return new Blob([png], { type: 'image/png' })
}
