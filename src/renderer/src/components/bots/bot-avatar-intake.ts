// File, paste and drop share the same still crop and optional animated originals.
import { blobToBase64 } from '@/lib/clipboard/images/image-blob-png'
import {
  hasApngHiddenStill,
  isPotentiallyAnimatedRaster,
  readRasterImageDimensions
} from '../../../../shared/file-preview/raster-image-dimensions'
import {
  BOT_AVATAR_SOURCE_TYPES,
  MAX_BOT_AVATAR_BYTES,
  MAX_BOT_AVATAR_SIZE,
  MAX_BOT_AVATAR_SOURCE_BYTES,
  type BotAvatarVariants
} from '../../../../shared/bot-avatar'
import { BOT_AVATAR_TOO_SMALL } from '../../../../shared/bots/bot-avatar-square'
import { avatarPngFromIcns, hasIcnsMagic } from './bot-avatar-icns'
import { squareAvatarPng } from './bot-avatar-upload'

/** Why a pasted or dropped picture was not used. */
export type BotAvatarIntakeError = 'too_big' | 'type' | 'too_small' | 'motion_size' | 'motion_still'

export class BotAvatarIntakeFailure extends Error {
  constructor(readonly error: BotAvatarIntakeError) {
    super(`bot_avatar_${error}`)
  }
}

/** The file chooser offers what the intake reads. */
export const BOT_AVATAR_ACCEPT = [...BOT_AVATAR_SOURCE_TYPES, '.apng', '.icns'].join(',')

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

export type BotAvatarUpload = { png: string; variants?: BotAvatarVariants }

/** Keep the original only for a GIF, animated WebP or APNG. The square is always a still frame. */
export async function avatarFromBlob(
  blob: Blob,
  workingFor?: BotAvatarUpload
): Promise<BotAvatarUpload> {
  if (blob.size > MAX_BOT_AVATAR_SOURCE_BYTES) {
    throw new BotAvatarIntakeFailure('too_big')
  }
  const bytes = new Uint8Array(await readOrTypeFailure(blob.arrayBuffer()))
  const original = isPotentiallyAnimatedRaster(bytes)
  if (original) {
    const size = readRasterImageDimensions(bytes)
    if (
      !size ||
      Math.max(size.width, size.height) > MAX_BOT_AVATAR_SIZE ||
      blob.size > MAX_BOT_AVATAR_BYTES
    ) {
      throw new BotAvatarIntakeFailure('motion_size')
    }
    // Decoding would show that still, not the animation's first frame.
    if (hasApngHiddenStill(bytes)) {
      throw new BotAvatarIntakeFailure('motion_still')
    }
  }
  const still = await avatarPngFromBlob(blob)
  const animation = original ? await readOrTypeFailure(blobToBase64(blob)) : undefined
  const png = workingFor?.png ?? still
  const variants = workingFor
    ? { idle: workingFor.variants?.idle, working: animation ?? still }
    : animation
      ? { idle: animation }
      : undefined
  const total = [png, variants?.idle, variants?.working].reduce<number>(
    (size, data) =>
      data
        ? size + (data.length * 3) / 4 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
        : size,
    0
  )
  if (total > MAX_BOT_AVATAR_BYTES) {
    throw new BotAvatarIntakeFailure('motion_size')
  }
  return { png, variants }
}

// A file that became unreadable gets the same feedback as one that won't decode.
function readOrTypeFailure<T>(read: Promise<T>): Promise<T> {
  return read.catch(() => {
    throw new BotAvatarIntakeFailure('type')
  })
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
