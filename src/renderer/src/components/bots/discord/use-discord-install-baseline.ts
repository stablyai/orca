import { useCallback, useRef, useState, type MutableRefObject } from 'react'
import { readHostBots } from '@/lib/bot-catalog'
import {
  readPendingDiscordInstall,
  startDiscordInstallWatch,
  type DiscordWait
} from '@/lib/bots/connectors/bot-discord-state'
import { hostConnectorAccount } from '@/lib/bots/connectors/signed-in-orca-account'
import type { Bot } from '#shared/bot-types'
import type { ConnectorDiscordGuild } from '#shared/connector-bot-discord-contract'
import { discordInstallBaseline } from './discord-setup-step'

const NO_GUILDS: ReadonlySet<string> = new Set()

export type DiscordInstallBaseline = {
  /** Null until a fresh read, and again once this host's Orca account is another one. */
  read: () => ReadonlySet<string> | null
  /** Servers connected while setup was closed: offered by name, since any agent may have added them. */
  offeredGuildIds: ReadonlySet<string>
  /** Sets the baseline from a fresh read. */
  capture: (guilds: readonly ConnectorDiscordGuild[]) => void
  startWatch: (expiresAt: number) => void
  reset: () => void
  /** Held here with the baseline: a remounted flow must not save a server whose save is running or just failed. */
  attachingRef: MutableRefObject<boolean>
  attachFailed: boolean
  setAttachFailed: (failed: boolean) => void
}

/** The servers known when this setup opened, so one that connects while it is open reads as its install. */
export function useDiscordInstallBaseline(
  bot: Bot,
  waitRef: MutableRefObject<DiscordWait | null>
): DiscordInstallBaseline {
  const baselineRef = useRef<{ account: string | null; known: ReadonlySet<string> } | null>(null)
  const [offeredGuildIds, setOfferedGuildIds] = useState(NO_GUILDS)
  const attachingRef = useRef(false)
  const [attachFailed, setAttachFailed] = useState(false)
  // Expiry of an invite handed out before the baseline existed, recorded once it does.
  const earlyInviteExpiryRef = useRef<number | null>(null)

  const read = useCallback((): ReadonlySet<string> | null => {
    const baseline = baselineRef.current
    return baseline?.account === hostConnectorAccount(bot.hostId) ? baseline.known : null
  }, [bot.hostId])

  const startWatch = useCallback(
    (expiresAt: number): void => {
      // The earlier invite's baseline stays, so a server offered now is offered again next time.
      const baselineGuildIds =
        readPendingDiscordInstall(bot.hostId, bot.id)?.baselineGuildIds ?? read()
      earlyInviteExpiryRef.current = baselineGuildIds ? null : expiresAt
      waitRef.current = startDiscordInstallWatch(
        bot.hostId,
        baselineGuildIds ? { botId: bot.id, baselineGuildIds, expiresAt } : null
      )
    },
    [bot.hostId, bot.id, read, waitRef]
  )

  const capture = useCallback(
    (guilds: readonly ConnectorDiscordGuild[]): void => {
      const { known, offered } = discordInstallBaseline(
        bot,
        guilds,
        readPendingDiscordInstall(bot.hostId, bot.id),
        readHostBots(bot.hostId)
      )
      baselineRef.current = { account: hostConnectorAccount(bot.hostId), known }
      setOfferedGuildIds(offered)
      if (earlyInviteExpiryRef.current !== null) {
        startWatch(earlyInviteExpiryRef.current)
      }
    },
    [bot, startWatch]
  )

  const reset = useCallback((): void => {
    baselineRef.current = null
    earlyInviteExpiryRef.current = null
    setOfferedGuildIds(NO_GUILDS)
  }, [])

  return {
    read,
    offeredGuildIds,
    capture,
    startWatch,
    reset,
    attachingRef,
    attachFailed,
    setAttachFailed
  }
}
