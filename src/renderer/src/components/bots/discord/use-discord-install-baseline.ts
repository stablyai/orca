import { useCallback, useRef, type MutableRefObject } from 'react'
import { readHostBots } from '@/lib/bot-catalog'
import {
  readPendingDiscordInstall,
  startDiscordInstallWatch,
  type DiscordWait,
  type PendingDiscordInstall
} from '@/lib/bot-discord-state'
import type { Bot } from '../../../../../shared/bot-types'
import type { ConnectorDiscordGuild } from '../../../../../shared/connector-bot-discord-contract'
import { discordInstallBaseline } from './discord-setup-step'

/** The servers known before this setup's invite, so a later one reads as its install. */
export function useDiscordInstallBaseline(
  bot: Bot,
  waitRef: MutableRefObject<DiscordWait | null>
): {
  baselineRef: MutableRefObject<ReadonlySet<string> | null>
  /** Sets the baseline from a fresh read; returns the earlier pending install it continues. */
  capture: (guilds: readonly ConnectorDiscordGuild[]) => PendingDiscordInstall | null
  startWatch: (expiresAt: number) => void
  reset: () => void
} {
  const baselineRef = useRef<ReadonlySet<string> | null>(null)
  // Expiry of an invite handed out before the baseline existed, recorded once it does.
  const earlyInviteExpiryRef = useRef<number | null>(null)

  const startWatch = useCallback(
    (expiresAt: number): void => {
      const baselineGuildIds =
        baselineRef.current ?? readPendingDiscordInstall(bot.hostId, bot.id)?.baselineGuildIds
      earlyInviteExpiryRef.current = baselineGuildIds ? null : expiresAt
      waitRef.current = startDiscordInstallWatch(
        bot.hostId,
        baselineGuildIds ? { botId: bot.id, baselineGuildIds, expiresAt } : null
      )
    },
    [bot.hostId, bot.id, waitRef]
  )

  const capture = useCallback(
    (guilds: readonly ConnectorDiscordGuild[]): PendingDiscordInstall | null => {
      const pending = readPendingDiscordInstall(bot.hostId, bot.id)
      baselineRef.current = discordInstallBaseline(bot, guilds, pending, readHostBots(bot.hostId))
      if (earlyInviteExpiryRef.current !== null) {
        startWatch(earlyInviteExpiryRef.current)
      }
      return pending
    },
    [bot, startWatch]
  )

  const reset = useCallback((): void => {
    baselineRef.current = null
    earlyInviteExpiryRef.current = null
  }, [])

  return { baselineRef, capture, startWatch, reset }
}
