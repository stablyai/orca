// Feeds the Bot Dock from the main window while its setting is on: each bot the Bots sidebar lists,
// in the sidebar's order and with the state the sidebar shows, plus the uploaded pictures, and opens a
// bot the dock is clicked on as a click on its sidebar row would.
import { useEffect, useMemo, useRef, useState } from 'react'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { onBotHostCameBack } from '@/lib/bot-host-link-read'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { parseBotAvatar } from '../../../../shared/bot-avatar'
import {
  BOT_DOCK_MAX_BOTS,
  BOT_DOCK_MAX_PICTURE_LENGTH,
  botDockPictureKey,
  type BotDockSnapshot
} from '../../../../shared/bots/bot-dock-snapshot'
import { readBotUploadSrc, subscribeToBotUploadLoads } from '../bots/bot-avatar-image'
import { botSidebarEntryKey } from '../bots/bot-sidebar-entry-keys'
import { openBotFromSidebar } from '../bots/BotRow'
import { useBotSidebarArrangement } from '../bots/use-bot-sidebar-arrangement'
import { useBotSidebarFacts } from '../bots/use-bot-sidebar-facts'

/** The dock shows every bot, sleeping ones too. */
const NONE_ASLEEP: ReadonlySet<string> = new Set()

export default function BotDockBridge(): null {
  const { savedEntries, savedHomeWorkers, savedFacts, sortSignals } = useBotSidebarFacts()
  const arranged = useBotSidebarArrangement(
    savedEntries,
    savedHomeWorkers,
    NONE_ASLEEP,
    sortSignals
  )
  const facts = useMemo(() => {
    const byKey = new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact]))
    return arranged.flatMap((entry) => byKey.get(entry.id) ?? []).slice(0, BOT_DOCK_MAX_BOTS)
  }, [savedFacts, arranged])
  const snapshot: BotDockSnapshot = useMemo(
    () => ({
      bots: facts.map(({ bot, sortSignal, paused }) => ({
        hostId: bot.hostId,
        id: bot.id,
        name: bot.name,
        avatar: bot.avatar,
        avatarColor: bot.avatarColor ?? null,
        avatarOutfit: bot.avatarOutfit ?? null,
        signal: sortSignal,
        paused
      }))
    }),
    [facts]
  )
  // Facts rebuild on unrelated changes; the dock hears only a real one.
  const serialized = JSON.stringify(snapshot)

  const publishedSnapshot = useRef<string | null>(null)
  const requestedUploads = useRef<string | null>(null)
  // Bots whose picture read failed: read again when their host comes back or another view loads it.
  const failedUploads = useRef<readonly BotRef[]>([])
  const [uploadRetry, setUploadRetry] = useState(0)
  useEffect(() => {
    const retry = (failed: (bot: BotRef) => boolean): void => {
      if (failedUploads.current.some(failed)) {
        failedUploads.current = []
        setUploadRetry((count) => count + 1)
      }
    }
    const stopHosts = onBotHostCameBack((hostId) => retry((bot) => bot.hostId === hostId))
    const stopLoads = subscribeToBotUploadLoads((key) => retry((bot) => botRefKey(bot) === key))
    return () => {
      stopHosts()
      stopLoads()
    }
  }, [])
  useEffect(() => {
    void window.api.botDock?.open()
    return () => {
      // A closed dock forgets what it was fed, so the next one is fed again.
      publishedSnapshot.current = null
      requestedUploads.current = null
      void window.api.botDock?.close()
    }
  }, [])

  useEffect(() => {
    if (serialized !== publishedSnapshot.current) {
      publishedSnapshot.current = serialized
      void window.api.botDock?.publishSnapshot(snapshot)
    }
  }, [serialized, snapshot])

  // The dock has no bot list of its own to read an uploaded picture with, so it gets them from here.
  const uploads = useMemo(
    () =>
      facts.flatMap(({ bot }) => {
        const parsed = parseBotAvatar(bot.avatar)
        return parsed?.kind === 'upload' ? [{ bot, version: parsed.version }] : []
      }),
    [facts]
  )
  const uploadKeys = uploads.map(({ bot }) => botDockPictureKey(bot)).join('\n')
  // Only the newest set of pictures is published, however its reads finish.
  useEffect(() => {
    if (uploadKeys === requestedUploads.current) {
      return
    }
    requestedUploads.current = uploadKeys
    failedUploads.current = []
    void Promise.all(
      uploads.map(async ({ bot, version }) => ({ bot, src: await readBotUploadSrc(bot, version) }))
    ).then((reads) => {
      if (requestedUploads.current !== uploadKeys) {
        return
      }
      const failed = reads.flatMap(({ bot, src }) => (src === undefined ? [bot] : []))
      if (failed.length > 0) {
        requestedUploads.current = null
        failedUploads.current = failed
      }
      const pictures: Record<string, string> = {}
      for (const { bot, src } of reads) {
        if (src?.startsWith('data:image/') && src.length <= BOT_DOCK_MAX_PICTURE_LENGTH) {
          pictures[botDockPictureKey(bot)] = src
        }
      }
      void window.api.botDock?.publishPictures(pictures)
    })
  }, [uploads, uploadKeys, uploadRetry])

  useEffect(
    () =>
      window.api.botDock?.onOpenBot(({ hostId, id }) => {
        const bot = readBots().find((entry) => entry.hostId === hostId && entry.id === id)
        if (bot) {
          openBotFromSidebar(bot, () => {})
        }
      }),
    []
  )
  return null
}
