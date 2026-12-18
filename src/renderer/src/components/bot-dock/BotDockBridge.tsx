// Feeds the Bot Dock from the main window while its setting is on: each bot the Bots sidebar lists,
// in the sidebar's order and with the state the sidebar shows, plus the uploaded pictures, and opens a
// bot the dock is clicked on as a click on its sidebar row would.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { parseBotAvatar } from '../../../../shared/bot-avatar'
import {
  BOT_DOCK_MAX_BOTS,
  BOT_DOCK_MAX_PICTURE_LENGTH,
  type BotDockPictures,
  type BotDockSnapshot
} from '../../../../shared/bots/bot-dock-snapshot'
import { botSidebarEntryKey } from '../bots/bot-sidebar-entry-keys'
import { openBotFromSidebar } from '../bots/BotRow'
import { useBotSidebarArrangement } from '../bots/use-bot-sidebar-arrangement'
import { useBotSidebarFacts } from '../bots/use-bot-sidebar-facts'
import { BotDockPictureWatch, type BotDockPictureReport } from './BotDockPictureWatch'

/** The dock shows every bot, sleeping ones too. */
const NONE_ASLEEP: ReadonlySet<string> = new Set()

export default function BotDockBridge(): React.JSX.Element {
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
  useEffect(() => {
    void window.api.botDock?.open()
    return () => {
      // A closed dock forgets what it was fed, so the next one is fed again.
      publishedSnapshot.current = null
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
    () => facts.flatMap(({ bot }) => (parseBotAvatar(bot.avatar)?.kind === 'upload' ? [bot] : [])),
    [facts]
  )
  const [pictures, setPictures] = useState<BotDockPictures>({})
  // Each picture as its sidebar row reads it; one too large for the dock draws the initial.
  const onPicture = useCallback<BotDockPictureReport>((key, src) => {
    const fits =
      src?.startsWith('data:image/') && src.length <= BOT_DOCK_MAX_PICTURE_LENGTH ? src : null
    setPictures((current) => {
      if ((current[key] ?? null) === fits) {
        return current
      }
      const next = Object.fromEntries(Object.entries(current).filter(([shown]) => shown !== key))
      return fits ? { ...next, [key]: fits } : next
    })
  }, [])
  useEffect(() => {
    void window.api.botDock?.publishPictures(pictures)
  }, [pictures])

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
  return (
    <>
      {uploads.map((bot) => (
        <BotDockPictureWatch key={botSidebarEntryKey(bot)} bot={bot} onPicture={onPicture} />
      ))}
    </>
  )
}
