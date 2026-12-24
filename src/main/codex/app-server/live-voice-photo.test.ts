import { test, expect, vi } from 'vitest'
import { checkVoicePhoto } from './live-voice-jpeg'
import { LiveVoicePhoto } from './live-voice-photo'

const jpeg = (height = 8, extra: number[] = []) =>
  Buffer.from([
    255,
    216,
    ...extra,
    255,
    192,
    0,
    11,
    8,
    height >> 8,
    height & 255,
    0,
    8,
    1,
    1,
    17,
    0,
    255,
    218,
    0,
    8,
    1,
    1,
    0,
    0,
    63,
    0,
    ...Array(80).fill(1),
    255,
    217
  ]).toString('base64')
test('a frame cannot contain EXIF, injected metadata, or oversized dimensions', () => {
  expect(() => checkVoicePhoto(jpeg(1280))).not.toThrow()
  expect(() => checkVoicePhoto(jpeg(1281))).toThrow()
  expect(() => checkVoicePhoto(jpeg(8, [255, 225, 0, 4, 1, 2]))).toThrow()
  expect(() => checkVoicePhoto(jpeg(8, [255, 226, 0, 4, 1, 2]))).toThrow()
})
test('Chromium ICC profiles are removed, never forwarded', () => {
  const profile = [255, 226, 0, 16, ...Buffer.from('ICC_PROFILE\0'), 1, 1]
  expect(checkVoicePhoto(jpeg(8, profile)) === jpeg()).toBe(true)
})

test('a photo is sent once without a question, and only a refused one can be retaken', async () => {
  const sent: string[] = []
  const answers = [true, false]
  const photo = new LiveVoicePhoto(async (image) => {
    sent.push(image)
    return answers.shift()!
  })
  const { token } = photo.status
  photo.share(token, jpeg())
  expect(photo.status).toMatchObject({ id: token, phase: 'sending' })
  expect(() => photo.share(photo.status.token, jpeg())).toThrow()
  await vi.waitFor(() => expect(photo.status.phase).toBe('sent'))
  expect(() => photo.share(token, jpeg())).toThrow()
  photo.share(photo.status.token, jpeg(16))
  await vi.waitFor(() => expect(photo.status.phase).toBe('failed'))
  expect(sent).toEqual([jpeg(), jpeg(16)])
})

test('a photo cancelled while it uploads is never sent to the chat', async () => {
  const uploaded = Promise.withResolvers<void>()
  const delivered: string[] = []
  const settled = vi.fn()
  const photo = new LiveVoicePhoto(async (image, cancelled) => {
    await uploaded.promise
    if (!cancelled.aborted) {
      delivered.push(image)
    }
    settled()
    return !cancelled.aborted
  })
  const { token } = photo.status
  photo.share(token, jpeg())
  photo.cancel(token)
  uploaded.resolve()
  await vi.waitFor(() => expect(settled).toHaveBeenCalled())
  expect(delivered).toEqual([])
  expect(photo.status).toMatchObject({ id: token, phase: 'stopped' })
})
