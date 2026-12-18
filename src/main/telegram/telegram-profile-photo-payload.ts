// Multipart FormData payload builder and byte-limit guard for Telegram setMyProfilePhoto.
import { TelegramApiError } from './telegram-api-types'

export const TELEGRAM_MAX_PROFILE_PHOTO_BYTES = 10 * 1024 * 1024

export function buildSetMyProfilePhotoForm(photo: Uint8Array, filename?: string): FormData {
  if (photo.byteLength === 0) {
    throw new TelegramApiError({
      method: 'setMyProfilePhoto',
      httpStatus: 400,
      description: 'Profile photo is empty.'
    })
  }
  if (photo.byteLength > TELEGRAM_MAX_PROFILE_PHOTO_BYTES) {
    throw new TelegramApiError({
      method: 'setMyProfilePhoto',
      httpStatus: 413,
      description: 'Photo exceeds Telegram 10 MB limit.',
      kind: 'file_too_large'
    })
  }
  const attachName = 'profile_photo'
  const form = new FormData()
  form.append('photo', JSON.stringify({ type: 'static', photo: `attach://${attachName}` }))
  form.append(
    attachName,
    new Blob([Buffer.from(photo)], { type: 'image/jpeg' }),
    filename ?? 'avatar.jpg'
  )
  return form
}
