// Where each bot row's line stops saying finished activity: a new Home Chat, or the owner's Clear
// preview. Kept by bot in this window's storage with the Home it was set under, so a Home started from
// the CLI, by the bot itself or while Orca was closed clears the line too.
import { useEffect, useSyncExternalStore } from 'react'
import * as z from 'zod'
import type { Bot } from '../../../../shared/bot-types'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

const STORAGE_KEY = 'orca.bots.previewCleared'

const previewClearSchema = z.object({ home: z.string().nullable(), at: z.number().nonnegative() })
const storedClearsSchema = z.record(z.string(), previewClearSchema)

type PreviewClear = z.infer<typeof previewClearSchema>
type ClearableBot = Pick<Bot, 'id' | 'hostId' | 'chatSessionId'>

let clears: ReadonlyMap<string, PreviewClear> | null = null
const listeners = new Set<() => void>()

function readClears(): ReadonlyMap<string, PreviewClear> {
  if (clears) {
    return clears
  }
  try {
    const parsed = storedClearsSchema.safeParse(
      JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')
    )
    clears = new Map(parsed.success ? Object.entries(parsed.data) : [])
  } catch (error) {
    console.warn('[bots] cleared previews could not be read:', error)
    clears = new Map()
  }
  return clears
}

function writeClear(key: string, clear: PreviewClear): void {
  const next = new Map(readClears())
  next.set(key, clear)
  clears = next
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(next)))
  } catch (error) {
    console.warn('[bots] cleared preview could not be saved:', error)
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The row's Clear preview: what the bot finished up to now leaves its line. */
export function clearBotPreview(bot: ClearableBot): void {
  writeClear(botSidebarEntryKey(bot), { home: bot.chatSessionId, at: Date.now() })
}

/** When the bot's line was last cleared; a Home Chat other than the one kept moves it to now. */
export function useBotPreviewClearedAt(bot: ClearableBot): number {
  const key = botSidebarEntryKey(bot)
  const clear = useSyncExternalStore(subscribe, () => readClears().get(key))
  const home = bot.chatSessionId
  const newHome = clear !== undefined && clear.home !== null && home !== null && clear.home !== home
  useEffect(() => {
    if (newHome) {
      writeClear(key, { home, at: Date.now() })
    } else if (!clear || (clear.home === null && home !== null)) {
      // First sight of the bot, or of its first Home: nothing it said before is cleared.
      writeClear(key, { home, at: clear?.at ?? 0 })
    }
  }, [key, home, clear, newHome])
  // Until the new Home's moment is kept, nothing finished is said, so the old line never flashes.
  return newHome ? Number.POSITIVE_INFINITY : (clear?.at ?? 0)
}
