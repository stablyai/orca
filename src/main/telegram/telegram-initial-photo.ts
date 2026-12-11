// One-time initial Telegram profile photo upload for newly created one-tap agents.
import { parseBotAvatar } from '../../shared/bot-avatar'
import type { Bot } from '../../shared/bot-types'
import { redactTelegramTokenFromText } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramHostService } from './telegram-host-service'
import { convertAvatarToTelegramJpeg } from './telegram-profile-photo-jpeg'

const INITIAL_PHOTO_TIMEOUT_MS = 10_000

export type TelegramInitialPhotoSource = {
  getBot: (botId: string) => Pick<Bot, 'id' | 'avatar' | 'avatarColor' | 'avatarOutfit'> | null
  readAvatarImage: (botId: string) => Promise<Buffer | null>
  readMascotIcon: (botId: string) => Promise<{ look: string; png: Buffer } | null>
}

export async function telegramCredentialExisted(
  host: Pick<TelegramHostService, 'getCredential' | 'credentialStore'>,
  telegramBotId: string | null
): Promise<boolean> {
  if (!telegramBotId) {
    return false
  }
  return (
    host.getCredential(telegramBotId) !== null ||
    (await host.credentialStore.getBot(telegramBotId).catch(() => null)) !== null
  )
}

/** Reads the agent's existing PNG picture (uploaded or drawn mascot), or null when it has none. */
export async function readAgentAvatarBytes(
  source: TelegramInitialPhotoSource,
  botId: string
): Promise<Uint8Array | null> {
  const bot = source.getBot(botId)
  if (!bot) {
    return null
  }
  const parsed = parseBotAvatar(bot.avatar)
  if (parsed?.kind === 'upload') {
    return await source.readAvatarImage(bot.id)
  }
  if (parsed?.kind === 'mascot') {
    return (await source.readMascotIcon(bot.id))?.png ?? null
  }
  return null
}

/**
 * Sets the newly created Telegram account's profile photo once from the agent's existing Orca picture.
 * Never overwrites an existing Telegram photo, and never throws or breaks pairing on failure.
 */
export async function applyInitialTelegramProfilePhoto(params: {
  api: Pick<TelegramBotApiClient, 'getUserProfilePhotos' | 'setMyProfilePhoto'>
  telegramUserId: number
  botId: string
  photoSource: TelegramInitialPhotoSource
  timeoutMs?: number
}): Promise<boolean> {
  try {
    const raw = await readAgentAvatarBytes(params.photoSource, params.botId)
    if (!raw || raw.byteLength === 0) {
      return false
    }
    const signal = AbortSignal.timeout(params.timeoutMs ?? INITIAL_PHOTO_TIMEOUT_MS)
    // Verify the Telegram account has no profile photo yet; never overwrite an existing one.
    const existing = await params.api.getUserProfilePhotos({
      userId: params.telegramUserId,
      limit: 1,
      signal
    })
    if (existing.total_count > 0 || existing.photos.length > 0) {
      return false
    }
    const jpeg = await convertAvatarToTelegramJpeg(raw)
    if (!jpeg) {
      return false
    }
    return await params.api.setMyProfilePhoto({ photo: jpeg, filename: 'avatar.jpg', signal })
  } catch (error) {
    const msg = redactTelegramTokenFromText(error instanceof Error ? error.message : String(error))
    console.warn('[telegram-setup] initial profile photo upload skipped:', msg)
    return false
  }
}

export async function maybeApplyInitialTelegramProfilePhoto(params: {
  replaceTelegramBotId?: string
  existedBeforeConnect: boolean
  startedAccount?: string | null
  currentAccount?: string | null
  photoSource?: TelegramInitialPhotoSource
  telegramBotId: string
  botId: string
  token: string
  apiBaseUrl?: string
  fetchFn?: typeof fetch
}): Promise<void> {
  const accountMatches =
    params.startedAccount === undefined ||
    params.currentAccount === undefined ||
    params.startedAccount === params.currentAccount
  const telegramUserId = Number(params.telegramBotId)
  if (
    params.replaceTelegramBotId ||
    params.existedBeforeConnect ||
    !accountMatches ||
    !params.photoSource ||
    !Number.isSafeInteger(telegramUserId) ||
    telegramUserId <= 0
  ) {
    return
  }
  await applyInitialTelegramProfilePhoto({
    api: new TelegramBotApiClient({
      token: params.token,
      apiBaseUrl: params.apiBaseUrl,
      fetchFn: params.fetchFn
    }),
    telegramUserId,
    botId: params.botId,
    photoSource: params.photoSource
  })
}
