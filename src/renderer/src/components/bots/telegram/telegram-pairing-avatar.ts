// Ensures a mascot agent's drawn icon exists on its host once for a new one-tap Telegram pairing.
import { botHostHas } from '@/lib/bot-host-status'
import { parseBotAvatar } from '../../../../../shared/bot-avatar'
import { BOTS_SLACK_ICON_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import { wornBotOutfit } from '../../../../../shared/bots/bot-avatar-outfit'
import { botSlackIconLegacyLook, botSlackIconLook } from '../../../../../shared/bots/bot-slack-icon'
import { drawBotSlackIcon } from '../bot-slack-icon-raster'
import { botSlackIconWanted, uploadBotSlackIcon } from '../bot-slack-icon-rpc'

export async function prepareTelegramPairingAvatar(bot: Bot): Promise<void> {
  if (bot.shareViewer) {
    return
  }
  const parsed = parseBotAvatar(bot.avatar)
  const look = botSlackIconLook(bot)
  const drawable = !bot.avatarOutfit || wornBotOutfit(bot.avatarOutfit) !== null
  if (
    parsed?.kind !== 'mascot' ||
    !look ||
    !drawable ||
    !botHostHas(bot.hostId, BOTS_SLACK_ICON_RUNTIME_CAPABILITY)
  ) {
    return
  }
  try {
    let requestedLook = look
    let want = await botSlackIconWanted(bot, look)
    const legacy = want.current === false ? botSlackIconLegacyLook(look) : null
    if (legacy) {
      requestedLook = legacy
      want = await botSlackIconWanted(bot, legacy)
    }
    if (!want.current || !want.wanted) {
      return
    }
    const png = await drawBotSlackIcon(
      parsed.id,
      bot.avatarColor ?? null,
      wornBotOutfit(bot.avatarOutfit)
    )
    if (png) {
      await uploadBotSlackIcon(bot, requestedLook, png)
    }
  } catch (error) {
    console.warn('[telegram-setup] could not prepare mascot avatar for pairing', error)
  }
}

export async function waitForTelegramPairingAvatar(
  pending: Promise<void>,
  timeoutMs: number
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      pending,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
      })
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}
