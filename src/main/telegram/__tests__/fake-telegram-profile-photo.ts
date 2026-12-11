// Fake Telegram Bot API profile-photo handlers (getUserProfilePhotos and setMyProfilePhoto) for offline tests.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { sendJsonResponse } from './fake-telegram-pairing'

type FakePhotoSlot = { info: { id: number } }
const photosBySlot = new WeakMap<FakePhotoSlot, Uint8Array[]>()
const gateBySlot = new WeakMap<FakePhotoSlot, Map<string, () => Promise<void>>>()

export function setFakeBotProfilePhoto(slot: FakePhotoSlot | undefined, photo: Uint8Array): void {
  if (!slot) {
    return
  }
  const list = photosBySlot.get(slot) ?? []
  photosBySlot.set(slot, [Uint8Array.from(photo), ...list])
}

export function getFakeBotProfilePhotos(slot: FakePhotoSlot | undefined): readonly Uint8Array[] {
  return (slot && photosBySlot.get(slot)) ?? []
}

export function setFakePhotoMethodGate(
  slot: FakePhotoSlot | undefined,
  method: 'getUserProfilePhotos' | 'setMyProfilePhoto',
  gate: (() => Promise<void>) | null
): void {
  if (!slot) {
    return
  }
  const map = gateBySlot.get(slot) ?? new Map<string, () => Promise<void>>()
  if (gate) {
    map.set(method, gate)
  } else {
    map.delete(method)
  }
  gateBySlot.set(slot, map)
}

export function createFakeProfilePhotos(getSlot: (token: string) => FakePhotoSlot | undefined) {
  return {
    set: (token: string, photo: Uint8Array) => setFakeBotProfilePhoto(getSlot(token), photo),
    list: (token: string) => getFakeBotProfilePhotos(getSlot(token)),
    setGate: (
      token: string,
      method: 'getUserProfilePhotos' | 'setMyProfilePhoto',
      gate: (() => Promise<void>) | null
    ) => setFakePhotoMethodGate(getSlot(token), method, gate),
    handle: handleFakeProfilePhotoMethod
  }
}

export async function handleFakeProfilePhotoMethod(
  slot: FakePhotoSlot,
  method: string,
  body: Record<string, unknown>,
  rawBody: Buffer,
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (method !== 'getUserProfilePhotos' && method !== 'setMyProfilePhoto') {
    return false
  }
  const gate = gateBySlot.get(slot)?.get(method)
  if (gate) {
    await gate()
    if (res.writableEnded || res.destroyed) {
      return true
    }
  }
  if (method === 'getUserProfilePhotos') {
    handleGetPhotos(slot, body, res)
    return true
  }
  await handleSetPhoto(slot, rawBody, req, res)
  return true
}

function handleGetPhotos(
  slot: FakePhotoSlot,
  body: Record<string, unknown>,
  res: ServerResponse
): void {
  const photos = photosBySlot.get(slot) ?? []
  if (Number(body.user_id ?? 0) !== slot.info.id) {
    sendJsonResponse(res, 200, { ok: true, result: { total_count: 0, photos: [] } })
    return
  }
  const offset = typeof body.offset === 'number' && body.offset > 0 ? body.offset : 0
  const limit = typeof body.limit === 'number' ? Math.max(1, Math.min(100, body.limit)) : 100
  const sliced = photos.slice(offset, offset + limit)
  sendJsonResponse(res, 200, {
    ok: true,
    result: {
      total_count: photos.length,
      photos: sliced.map((bytes, index) => {
        const dims = readRasterImageDimensions(bytes) ?? { width: 512, height: 512 }
        return [
          {
            file_id: `profile_${slot.info.id}_${offset + index}`,
            file_unique_id: `u_profile_${slot.info.id}_${offset + index}`,
            width: dims.width,
            height: dims.height,
            file_size: bytes.byteLength
          }
        ]
      })
    }
  })
}

async function handleSetPhoto(
  slot: FakePhotoSlot,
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
  const part = form.get(photoRef.slice('attach://'.length))
  if (!(part instanceof Blob)) {
    sendJsonResponse(res, 400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: missing attached file'
    })
    return
  }
  const bytes = new Uint8Array(await part.arrayBuffer())
  const dims = readRasterImageDimensions(bytes)
  if (
    part.type !== 'image/jpeg' ||
    detectImageFileSignature(bytes)?.mimeType !== 'image/jpeg' ||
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
  setFakeBotProfilePhoto(slot, bytes)
  sendJsonResponse(res, 200, { ok: true, result: true })
}
