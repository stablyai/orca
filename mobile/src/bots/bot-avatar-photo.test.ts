import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BOT_AVATAR_TOO_BUSY,
  BOT_AVATAR_TOO_SMALL
} from '../../../src/shared/bots/bot-avatar-square'
import { BotAvatarPhotoError, botAvatarPngFromPhoto } from './bot-avatar-photo'

const square = vi.hoisted(() => ({
  draw: vi.fn(() => ({ canvas: {} })),
  fit: vi.fn<() => Promise<string>>()
}))

vi.mock('../../../src/shared/bots/bot-avatar-square', async (importActual) => ({
  ...(await importActual<typeof import('../../../src/shared/bots/bot-avatar-square')>()),
  drawSquareBotAvatar: square.draw,
  fitBotAvatarPng: square.fit
}))

// A decodable stand-in: the node test environment has no Image.
class DecodedImage {
  src = ''
  naturalWidth = 1024
  naturalHeight = 1024
  decode(): Promise<void> {
    return Promise.resolve()
  }
}

const PHOTO = { base64: 'iVBORw0KGgoAAAANSUhEUgAA', mime: 'image/png' }

async function photoErrorText(): Promise<string> {
  const error = await botAvatarPngFromPhoto(PHOTO).catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(BotAvatarPhotoError)
  return (error as BotAvatarPhotoError).message
}

describe('botAvatarPngFromPhoto', () => {
  beforeEach(() => {
    vi.stubGlobal('Image', DecodedImage)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    square.draw.mockClear()
    square.fit.mockReset()
  })

  it('says a photo too detailed to fit one request is too detailed, not an unreadable format', async () => {
    square.fit.mockRejectedValue(new Error(BOT_AVATAR_TOO_BUSY))
    await expect(photoErrorText()).resolves.toBe(
      'That image has too much detail to send. Try a simpler one.'
    )
  })

  it('still says a small photo is too small', async () => {
    square.draw.mockImplementationOnce(() => {
      throw new Error(BOT_AVATAR_TOO_SMALL)
    })
    await expect(photoErrorText()).resolves.toBe('Too small. Use an image at least 128 px.')
  })

  it('still suggests PNG or JPEG when the photo does not decode', async () => {
    vi.stubGlobal(
      'Image',
      class extends DecodedImage {
        override decode(): Promise<void> {
          return Promise.reject(new Error('EncodingError'))
        }
      }
    )
    await expect(photoErrorText()).resolves.toBe("Orca can't read that image. Try PNG or JPEG.")
  })
})
