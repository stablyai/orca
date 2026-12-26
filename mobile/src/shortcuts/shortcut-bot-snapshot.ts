import { AppState } from 'react-native'
import { OrcaShortcuts } from '../../modules/orca-shortcuts/src/index'
import {
  allListedHostBots,
  readAllListedHostBots,
  subscribeHostBots
} from '../bots/core/host-bot-store'
import { loadStoredHostProfiles } from '../host-catalog/host-metadata-store'
import { loadConnectedHostBots, type ConnectedHosts } from './load-connected-host-bots'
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
  const computers = new Map(paired.map((host) => [host.id, host]))
  const listed = readAllListedHostBots()
  const fresh = [...listed].flatMap(([key, bots]) => {
    const place = shortcutBotsPlace(key)
    const computer = computers.get(place.pairedHostId)
    return computer ? bots.map((bot) => shortcutBot(place, computer, bot)) : []
  })
  // With Bots off a computer lists none, so its saved ones go too.
  const readKeys = new Set(
    [...allListedHostBots().keys()].map((key) => {
      const place = shortcutBotsPlace(key)
      return `${place.pairedHostId}\n${place.executionHostId}`
    })
  )
  const saved = savedBots()
  // A computer not read since launch keeps its saved bots until it is unpaired.
  const kept = saved.flatMap((bot) => {
    const computer = computers.get(bot.pairedHostId)
    return !computer || readKeys.has(`${bot.pairedHostId}\n${bot.executionHostId}`)
      ? []
      : [{ ...bot, pairingId: computer.pairingId, computerName: computer.name }]
  })
  const next = [...fresh, ...kept]
  return JSON.stringify(next) === JSON.stringify(saved) ? null : next
}

/** Saves each computer's bots for the Shortcuts bot picker and List Bots, which run without JS. */
export function startShortcutBotSnapshot(hosts: ConnectedHosts): () => void {
  const native = OrcaShortcuts
  if (!native) {
    return () => {}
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
  // Nothing says a computer was renamed, so look as the user leaves, perhaps for Shortcuts.
  const leaving = AppState.addEventListener('change', (state) => {
    if (state !== 'active') {
      save()
    }
  })
  const stops = [
    () => leaving.remove(),
    subscribeHostBots(schedule),
    // An unpaired computer's client closes; nothing else says its bots should leave the list.
    hosts.subscribeAllHosts(schedule),
    loadConnectedHostBots(hosts)
  ]
  // Also on launch, so a computer unpaired while Orca was closed leaves the list.
  schedule()
  return () => {
    stops.forEach((stop) => stop())
    if (timer !== null) {
      clearTimeout(timer)
    }
  }
}
