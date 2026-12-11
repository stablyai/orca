// Where each bot row's line stops saying finished activity: a new Home Chat, or the owner's Clear
// preview. Kept by bot in this window's storage with the Home it was set under. Home changes are read
// from the bot catalog from the moment it loads, so a Home started from the CLI or by the bot itself
// counts from then, whether or not its row is on screen.
import { useSyncExternalStore } from 'react'
import * as z from 'zod'
import type { Bot } from '../../../shared/bot-types'
import { readBots, subscribeToBotChanges } from './bot-catalog-snapshot'
import { botRefKey, type BotRef } from './bot-hosts'

const STORAGE_KEY = 'orca.bots.previewCleared'

const previewClearSchema = z.object({ home: z.string().nullable(), at: z.number().nonnegative() })
const storedClearsSchema = z.record(z.string(), previewClearSchema)

type PreviewClear = z.infer<typeof previewClearSchema>

let clears: ReadonlyMap<string, PreviewClear> | null = null
const listeners = new Set<() => void>()
let watching = false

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

function commitClears(next: ReadonlyMap<string, PreviewClear>): void {
  clears = next
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(next)))
  } catch (error) {
    console.warn('[bots] cleared previews could not be saved:', error)
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Each listed bot's Home against the one kept: a different Home is a new Home Chat, cleared from now.
 *  A bot seen for the first time, or its first Home, clears nothing. */
function noteBotHomes(): void {
  const kept = readClears()
  const now = Date.now()
  let next: Map<string, PreviewClear> | null = null
  for (const bot of readBots()) {
    const key = botRefKey(bot)
    const clear = kept.get(key)
    const home = bot.chatSessionId
    // A listing without a Home (a shared bot's placeholder) keeps the last one, so the next still counts.
    if (clear?.home === home || (clear && home === null)) {
      continue
    }
    const at = clear && clear.home !== null ? now : (clear?.at ?? 0)
    next ??= new Map(kept)
    next.set(key, { home, at })
  }
  if (next) {
    commitClears(next)
  }
}

/** Starts with the bot catalog and lives as long as the window: a Home can change while Bots is folded. */
export function watchBotHomes(): void {
  if (watching) {
    return
  }
  watching = true
  noteBotHomes()
  subscribeToBotChanges(noteBotHomes)
}

/** The row's Clear preview: what the bot finished up to now leaves its line. */
export function clearBotPreview(bot: BotRef & Pick<Bot, 'chatSessionId'>): void {
  const key = botRefKey(bot)
  const kept = readClears()
  const next = new Map(kept)
  next.set(key, { home: kept.get(key)?.home ?? bot.chatSessionId, at: Date.now() })
  commitClears(next)
}

/** When the bot's line was last cleared, by a new Home Chat or Clear preview; 0 when never. */
export function useBotPreviewClearedAt(bot: BotRef): number {
  const key = botRefKey(bot)
  return useSyncExternalStore(subscribe, () => readClears().get(key)?.at ?? 0)
}
