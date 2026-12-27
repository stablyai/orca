// Non-blocking, one-time initial Telegram profile photo upload for newly created one-tap agents.
import { extractTelegramBotIdFromToken } from '../../shared/connector-bot-telegram-contract'
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import { readRasterImageDimensions } from '../../shared/file-preview/raster-image-dimensions'
import { TELEGRAM_INITIAL_PHOTO_MAX_BYTES } from '../../shared/rpc-contract/bots-connector-setup-params'
import { errorMessage } from '../../shared/errors/error-message'
import type { LocalConnectorConnectHost } from '../connector-cloud/local-connector-host-rpc'
import { redactTelegramTokenFromText } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramBotCredential } from './telegram-credential-store'
import type { TelegramHostService } from './telegram-host-service'

const INITIAL_PHOTO_TIMEOUT_MS = 10_000
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/
const pendingPhotos = new Map<string, { jpeg: Uint8Array; account?: string | null }>()

/** Decodes and validates a bounded `.JPG` base64 payload; returns undefined if absent or invalid. */
export function decodeInitialTelegramJpeg(base64?: string): Uint8Array | undefined {
  if (!base64 || base64.length % 4 !== 0 || !BASE64_PATTERN.test(base64)) {
    return undefined
  }
  const bytes = Buffer.from(base64, 'base64')
  const valid =
    bytes.byteLength >= 4 &&
    bytes.byteLength <= TELEGRAM_INITIAL_PHOTO_MAX_BYTES &&
    detectImageFileSignature(bytes)?.mimeType === 'image/jpeg' &&
    bytes.at(-2) === 0xff &&
    bytes.at(-1) === 0xd9 &&
    readRasterImageDimensions(bytes) !== null
  return valid ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : undefined
}

export function remember(
  pairingId: string,
  replaceTelegramBotId: string | undefined,
  opts?: { account?: string | null; profilePhotoJpeg?: string }
): void {
  const jpeg = replaceTelegramBotId ? undefined : decodeInitialTelegramJpeg(opts?.profilePhotoJpeg)
  if (jpeg) {
    pendingPhotos.set(pairingId, {
      jpeg,
      ...(opts?.account !== undefined ? { account: opts.account } : {})
    })
  }
}

export function forget(pairingId?: string): void {
  if (pairingId === undefined) {
    pendingPhotos.clear()
  } else {
    pendingPhotos.delete(pairingId)
  }
}

export async function wasConnected(
  host: LocalConnectorConnectHost<
    Pick<TelegramHostService, 'getCredential' | 'credentialStore'>,
    TelegramBotCredential
  >,
  token: string
): Promise<boolean> {
  if (typeof host === 'function') {
    return false
  }
  const id = extractTelegramBotIdFromToken(token)
  return Boolean(
    id &&
    (host.getCredential(id) !== null ||
      (await host.credentialStore.getBot(id).catch(() => null)) !== null)
  )
}

/** Uploads the initial photo once if Telegram has none; never overwrites and never throws. */
export async function applyInitialTelegramProfilePhoto(params: {
  api: Pick<TelegramBotApiClient, 'getUserProfilePhotos' | 'setMyProfilePhoto'>
  telegramUserId: number
  photoJpeg: Uint8Array
  isStillEligible?: () => boolean
  timeoutMs?: number
}): Promise<boolean> {
  try {
    if (params.isStillEligible && !params.isStillEligible()) {
      return false
    }
    const signal = AbortSignal.timeout(params.timeoutMs ?? INITIAL_PHOTO_TIMEOUT_MS)
    const existing = await params.api.getUserProfilePhotos({
      userId: params.telegramUserId,
      limit: 1,
      signal
    })
    if (
      existing.total_count > 0 ||
      existing.photos.length > 0 ||
      (params.isStillEligible && !params.isStillEligible())
    ) {
      return false
    }
    return await params.api.setMyProfilePhoto({
      photo: params.photoJpeg,
      filename: 'avatar.jpg',
      signal
    })
  } catch (error) {
    const msg = redactTelegramTokenFromText(errorMessage(error))
    console.warn('[telegram-setup] initial profile photo upload skipped:', msg)
    return false
  }
}

/** Pops any remembered initial photo and launches the non-blocking upload if every guard passes. */
export function launchIfNew(
  p: {
    pairingId: string
    getCurrentAccount?: () => string | null | undefined
    apiBaseUrl?: string
    fetchFn?: typeof fetch
    initialPhotoTimeoutMs?: number
  },
  token: string,
  telegramBotId: string,
  existedBeforeConnect: boolean
): void {
  const photo = pendingPhotos.get(p.pairingId)
  pendingPhotos.delete(p.pairingId)
  const accountMatches = (): boolean => {
    if (photo?.account === undefined || !p.getCurrentAccount) {
      return true
    }
    const current = p.getCurrentAccount()
    return current === undefined || photo.account === current
  }
  const telegramUserId = Number(telegramBotId)
  if (
    !photo ||
    existedBeforeConnect ||
    !accountMatches() ||
    !Number.isSafeInteger(telegramUserId) ||
    telegramUserId <= 0
  ) {
    return
  }
  void applyInitialTelegramProfilePhoto({
    api: new TelegramBotApiClient({ token, apiBaseUrl: p.apiBaseUrl, fetchFn: p.fetchFn }),
    telegramUserId,
    photoJpeg: photo.jpeg,
    isStillEligible: accountMatches,
    timeoutMs: p.initialPhotoTimeoutMs
  })
}
