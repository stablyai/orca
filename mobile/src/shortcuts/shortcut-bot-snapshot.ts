import { OrcaShortcuts } from '../../modules/orca-shortcuts/src/index'
import { readAllListedHostBots, subscribeHostBots } from '../bots/host-bot-store'
import { loadStoredHostProfiles } from '../host-catalog/host-metadata-store'
import {
  shortcutBot,
  shortcutBotSnapshotSchema,
  shortcutBotsPlace,
  type ShortcutBot
} from './shortcut-bots'

const SAVE_DELAY_MS = 1000

function savedBots(): readonly ShortcutBot[] {
  const raw = OrcaShortcuts?.readBots() ?? null
  if (!raw) {
    return []
  }
  try {
    return shortcutBotSnapshotSchema.parse(JSON.parse(raw)).bots
  } catch {
    return []
  }
}

/** Shortcuts' bot list, read as the app has the hosts now; null when it hasn't changed. */
async function nextShortcutBots(): Promise<ShortcutBot[] | null> {
  // Saved pairings, so a computer whose key can't be read right now keeps its bots.
  const paired = await loadStoredHostProfiles()
  if (!paired) {
    return null
  }
  const names = new Map(paired.map((host) => [host.id, host.name]))
  const listed = readAllListedHostBots()
  const fresh = [...listed].flatMap(([key, bots]) => {
    const place = shortcutBotsPlace(key)
    const computerName = names.get(place.pairedHostId)
    return computerName === undefined
      ? []
      : bots.map((bot) => shortcutBot(place, computerName, bot))
  })
  const listedKeys = new Set(
    [...listed.keys()].map((key) => {
      const place = shortcutBotsPlace(key)
      return `${place.pairedHostId}\n${place.executionHostId}`
    })
  )
  const saved = savedBots()
  // A computer not read since launch keeps its saved bots until it is unpaired.
  const kept = saved.filter(
    (bot) =>
      names.has(bot.pairedHostId) && !listedKeys.has(`${bot.pairedHostId}\n${bot.executionHostId}`)
  )
  const next = [...fresh, ...kept]
  return JSON.stringify(next) === JSON.stringify(saved) ? null : next
}

/** Saves each computer's bots for the Shortcuts bot picker and List Bots, which run without JS. */
export function startShortcutBotSnapshot(): { schedule: () => void; stop: () => void } {
  const native = OrcaShortcuts
  if (!native) {
    return { schedule: () => {}, stop: () => {} }
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  let saving = Promise.resolve()
  const save = () => {
    timer = null
    saving = saving
      .then(async () => {
        const bots = await nextShortcutBots()
        if (bots) {
          native.saveBots(JSON.stringify({ savedAt: Date.now(), bots }))
        }
      })
      .catch((error: unknown) => {
        console.warn('[shortcuts] bot list not saved', error)
      })
  }
  const schedule = () => {
    if (timer === null) {
      timer = setTimeout(save, SAVE_DELAY_MS)
    }
  }
  const unsubscribe = subscribeHostBots(schedule)
  // Also on launch, so a computer unpaired while Orca was closed leaves the list.
  schedule()
  return {
    schedule,
    stop: () => {
      unsubscribe()
      if (timer !== null) {
        clearTimeout(timer)
      }
    }
  }
}
