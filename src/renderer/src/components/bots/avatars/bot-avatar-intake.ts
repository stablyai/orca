// Every way a picture comes in (file chooser, paste, drop) ends as one Blob cropped to a 512 px PNG.
import {
  BOT_AVATAR_SOURCE_TYPES,
  MAX_BOT_AVATAR_SOURCE_BYTES
} from '../../../../../shared/bot-avatar'
import { BOT_AVATAR_TOO_SMALL } from '../../../../../shared/bots/avatars/bot-avatar-square'
import { avatarPngFromIcns, hasIcnsMagic } from './bot-avatar-icns'
import { BOT_AVATAR_ANIMATED_TOO_LARGE } from '@/lib/bots/avatars/apng-encoder'
import { squareAvatarPng } from '@/lib/bots/avatars/bot-avatar-upload'
import { BOT_AVATAR_ANIMATED_WEBP_UNSUPPORTED } from '@/lib/bots/avatars/webp-probe'

/** Why a pasted or dropped picture was not used. */
export type BotAvatarIntakeError =
  | 'too_big'
  | 'type'
  | 'too_small'
  | 'animated_too_big'
  | 'animated_webp'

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
    return await squareAvatarPng(source)
  } catch (error) {
    if (error instanceof Error && error.message === BOT_AVATAR_TOO_SMALL) {
      throw new BotAvatarIntakeFailure('too_small')
    }
    if (error instanceof Error && error.message === BOT_AVATAR_ANIMATED_TOO_LARGE) {
      throw new BotAvatarIntakeFailure('animated_too_big')
    }
    if (error instanceof Error && error.message === BOT_AVATAR_ANIMATED_WEBP_UNSUPPORTED) {
      throw new BotAvatarIntakeFailure('animated_webp')
    }
    throw new BotAvatarIntakeFailure('type')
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
