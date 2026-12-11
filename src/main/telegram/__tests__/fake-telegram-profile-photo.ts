// Fake Telegram Bot API profile-photo handlers (getUserProfilePhotos and setMyProfilePhoto) for offline tests.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import type { TelegramUpdate } from '../telegram-api-types'
import { sendJsonResponse } from './fake-telegram-pairing'

export type FakeProfilePhotoBot = {
  info: { id: number }
  profilePhotos: Uint8Array[]
}

export type FakePollBot = {
  webhookUrl: string
  queue: TelegramUpdate[]
  waiters: (() => void)[]
}

export async function handleFakeGetUpdates(
  bot: FakePollBot,
  body: Record<string, unknown>,
  res: ServerResponse
): Promise<void> {
  if (bot.webhookUrl) {
    sendJsonResponse(res, 409, {
      ok: false,
      error_code: 409,
      description: "Conflict: can't use getUpdates method while webhook is active"
    })
    return
  }
  const offset = typeof body.offset === 'number' ? body.offset : 0
  if (offset > 0) {
    bot.queue = bot.queue.filter((u) => u.update_id >= offset)
  }
  const timeoutMs = Math.min(
    2000,
    Math.max(0, (typeof body.timeout === 'number' ? body.timeout : 0) * 1000)
  )
  if (bot.queue.length === 0 && timeoutMs > 0) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, timeoutMs)
      function done() {
        clearTimeout(timer)
        res.off('close', done)
        bot.waiters = bot.waiters.filter((waiter) => waiter !== done)
        resolve()
      }
      res.on('close', done)
      bot.waiters.push(done)
    })
  }
  if (res.writableEnded || res.destroyed) {
    return
  }
  sendJsonResponse(res, 200, { ok: true, result: bot.queue.slice(0, 100) })
}

export function handleFakeGetUserProfilePhotos(
  bot: FakeProfilePhotoBot,
  body: Record<string, unknown>,
  res: ServerResponse
): void {
  const userId = Number(body.user_id ?? 0)
  if (userId !== bot.info.id) {
    sendJsonResponse(res, 200, { ok: true, result: { total_count: 0, photos: [] } })
    return
  }
  const offset = typeof body.offset === 'number' && body.offset > 0 ? body.offset : 0
  const limit = typeof body.limit === 'number' ? Math.max(1, Math.min(100, body.limit)) : 100
  const sliced = bot.profilePhotos.slice(offset, offset + limit)
  sendJsonResponse(res, 200, {
    ok: true,
    result: {
      total_count: bot.profilePhotos.length,
      photos: sliced.map((bytes, index) => {
        const dims = readRasterImageDimensions(bytes) ?? { width: 512, height: 512 }
        return [
          {
            file_id: `profile_${bot.info.id}_${offset + index}`,
            file_unique_id: `u_profile_${bot.info.id}_${offset + index}`,
            width: dims.width,
            height: dims.height,
            file_size: bytes.byteLength
          }
        ]
      })
    }
  })
}

export async function handleFakeSetMyProfilePhoto(
  bot: FakeProfilePhotoBot,
  rawBody: Buffer,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const contentType = req.headers['content-type'] ?? ''
  if (!contentType.includes('multipart/form-data')) {
    sendJsonResponse(res, 400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: expected multipart/form-data'
    })
    return
  }
  let form: FormData
  try {
    form = await new Response(new Uint8Array(rawBody), {
      headers: { 'content-type': contentType }
    }).formData()
  } catch {
    sendJsonResponse(res, 400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: malformed multipart payload'
    })
    return
  }
  const rawPhotoMeta = form.get('photo')
  if (typeof rawPhotoMeta !== 'string') {
    sendJsonResponse(res, 400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: missing photo descriptor'
    })
    return
  }
  let meta: unknown
  try {
    meta = JSON.parse(rawPhotoMeta)
  } catch {
    sendJsonResponse(res, 400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: invalid photo JSON'
    })
    return
  }
  const photoRef =
    meta &&
    typeof meta === 'object' &&
    'type' in meta &&
    meta.type === 'static' &&
    'photo' in meta &&
    typeof meta.photo === 'string'
      ? meta.photo
      : null
  if (!photoRef || !photoRef.startsWith('attach://')) {
    sendJsonResponse(res, 400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: InputProfilePhotoStatic requires attach://<name>'
    })
    return
  }
  const attachName = photoRef.slice('attach://'.length)
  const part = form.get(attachName)
  if (!(part instanceof Blob)) {
    sendJsonResponse(res, 400, {
      ok: false,
      error_code: 400,
      description: `Bad Request: missing attached file ${attachName}`
    })
    return
  }
  const bytes = new Uint8Array(await part.arrayBuffer())
  const sig = detectImageFileSignature(bytes)
  const dims = readRasterImageDimensions(bytes)
  if (
    part.type !== 'image/jpeg' ||
    sig?.mimeType !== 'image/jpeg' ||
    bytes.length < 4 ||
    bytes.at(-2) !== 0xff ||
    bytes.at(-1) !== 0xd9 ||
    !dims ||
    dims.width < 1 ||
    dims.height < 1
  ) {
    sendJsonResponse(res, 400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: PHOTO_INVALID'
    })
    return
  }
  bot.profilePhotos = [bytes, ...bot.profilePhotos]
  sendJsonResponse(res, 200, { ok: true, result: true })
}
