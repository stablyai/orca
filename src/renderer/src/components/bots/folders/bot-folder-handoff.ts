import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import type { BotFolder } from './bot-sidebar-folders'

// Only main publishes. A native UI update can arrive late or never arrive at all.
const key = `${BOT_FOLDER_KEY}.handoff`
type Members = readonly (readonly [string, string])[]
type Choice = { id: string; folded: boolean; inheritedFrom?: boolean }
type Handoff = { members: Members; choices: Choice[] }
type Departure = { transfer: string; handoff?: Handoff }
type Publication = { live?: Handoff; sent: Departure[] }
let live: Handoff | undefined
// Ownership broadcasts have no receipt. Keep a bounded history, including empty completion markers.
const recentTransfers = 32
const sent: Departure[] = []

export function botFolderMembers(folders: readonly BotFolder[]): Members {
  return folders.map(({ id, keys }) => [id, JSON.stringify(keys.toSorted())])
}

/** A changed descendant invalidates its ancestors, but not a sibling or a reorder. */
export function unchangedBotBranch(folders: readonly BotFolder[]) {
  const { byKey } = indexBotFolders(folders)
  const current = botFolderMembers(folders)
  const changed = new Map<Members, Set<string>>()
  return (id: string, members: Members): boolean => {
    let stale = changed.get(members)
    if (!stale) {
      const before = new Map(members)
      stale = new Set()
      for (const [folder, keys] of current) {
        if (before.get(folder) !== keys) {
          stale.add(folder)
          for (const parent of botFolderPath(byKey, botFolderKey(folder))) {
            stale.add(parent.id)
          }
        }
      }
      changed.set(members, stale)
    }
    return !stale.has(id)
  }
}

function publish(): void {
  try {
    if (live || sent.length) {
      localStorage.setItem(key, JSON.stringify({ live, sent }))
    } else {
      localStorage.removeItem(key)
    }
  } catch {
    // Never keep an older intent if the new one could not be written.
    try {
      localStorage.removeItem(key)
    } catch {
      // Storage is unavailable.
    }
  }
}

export function shareBotFolderFolds(
  folders: readonly BotFolder[],
  toggles: ReadonlyMap<string, { folded: boolean }>,
  inherited?: ReadonlyMap<string, boolean>
): ReadonlyMap<string, boolean> {
  const pending = new Map(inherited)
  for (const [id, target] of toggles) {
    pending.set(id, target.folded)
  }
  if (!pending.size && !live) {
    return pending
  }
  const choices: Choice[] = []
  for (const { id, folded: saved } of folders) {
    const folded = pending.get(id)
    if (folded !== undefined) {
      choices.push({ id, folded, inheritedFrom: toggles.has(id) ? undefined : saved })
    }
  }
  live = choices.length ? { members: botFolderMembers(folders), choices } : undefined
  publish()
  return pending
}

/** Main can receive the move first and release the pending choices before the recipient runs. */
export function snapshotBotFolderHandoff(
  transfer: string | undefined,
  leaving?: ReadonlySet<string>
): void {
  if (!transfer) {
    live = undefined
    sent.length = 0
  } else if (!sent.some((entry) => entry.transfer === transfer)) {
    // Manual writes stay live until they settle. Only inherited folds disappear on departure.
    const choices = live?.choices.filter(
      ({ id, inheritedFrom }) => inheritedFrom !== undefined && (!leaving || leaving.has(id))
    )
    const handoff = live && choices?.length ? { ...live, choices } : undefined
    sent.push({ transfer, handoff })
    if (sent.length > recentTransfers) {
      sent.shift()
    }
  }
  publish()
}

export function withdrawBotFolderHandoff(id: string): void {
  let changed = false
  for (const entry of sent) {
    const { handoff } = entry
    if (handoff?.choices.some((choice) => choice.id === id)) {
      const choices = handoff.choices.filter((choice) => choice.id !== id)
      entry.handoff = choices.length ? { ...handoff, choices } : undefined
      changed = true
    }
  }
  if (changed) {
    publish()
  }
}

function publication(): Publication | undefined {
  try {
    const raw = localStorage.getItem(key)
    const state: Publication | undefined = raw ? JSON.parse(raw) : undefined
    return Array.isArray(state?.sent) ? state : undefined
  } catch {
    return undefined
  }
}

type Reception = {
  ids: Set<string>
  refresh: (ids: ReadonlySet<string>) => void
  released: boolean
}
const receiving = new Map<string, Reception>()

export function retainReceivingBotFolds(keep: (id: string) => boolean): void {
  if (!receiving.size) {
    return
  }
  for (const [transfer, { ids }] of receiving) {
    for (const id of ids) {
      if (!keep(id)) {
        ids.delete(id)
      }
    }
    if (!ids.size) {
      receiving.delete(transfer)
    }
  }
  if (!receiving.size) {
    window.removeEventListener('storage', changed)
  }
}

export function stopReceivingBotFolds(id?: string): void {
  retainReceivingBotFolds((active) => id !== undefined && id !== active)
}

function settle(ids: Set<string>, state: Publication | undefined): void {
  for (const id of ids) {
    if (
      !state?.live?.choices?.some(
        (choice) => choice.id === id && choice.inheritedFrom === undefined
      )
    ) {
      ids.delete(id)
    }
  }
}

function changed(event: StorageEvent): void {
  if (event.key !== key) {
    return
  }
  const state = publication()
  for (const [transfer, reception] of receiving) {
    if (!reception.released && !state?.sent.some((entry) => entry?.transfer === transfer)) {
      continue
    }
    reception.released = true
    reception.refresh(reception.ids)
    settle(reception.ids, state)
    if (!reception.ids.size) {
      receiving.delete(transfer)
    }
  }
  if (!receiving.size) {
    window.removeEventListener('storage', changed)
  }
}

// Chromium can deliver ownership IPC before it propagates main's storage writes to this renderer.
export function followBotFolderHandoff(
  transfer: string,
  ids: Set<string>,
  refresh: (ids: ReadonlySet<string>) => void
): void {
  if (!ids.size) {
    return
  }
  retainReceivingBotFolds((id) => !ids.has(id))
  const state = publication()
  const released = state?.sent.some((entry) => entry?.transfer === transfer) ?? false
  if (released) {
    settle(ids, state)
  }
  if (ids.size) {
    if (!receiving.size) {
      window.addEventListener('storage', changed)
    }
    receiving.set(transfer, { ids, refresh, released })
  }
}

export function readBotFolderHandoff(
  transfer: string | undefined,
  folders: readonly BotFolder[]
): Map<string, boolean> {
  const pending = new Map<string, boolean>()
  try {
    const state = publication()
    if (!state) {
      return pending
    }
    const released = state.sent.find((entry) => entry.transfer === transfer)
    const unchanged = unchangedBotBranch(folders)
    const saved = new Map(folders.map(({ id, folded }) => [id, folded]))
    for (const handoff of [released?.handoff, state.live]) {
      if (!handoff || !Array.isArray(handoff.members) || !Array.isArray(handoff.choices)) {
        continue
      }
      for (const { id, folded, inheritedFrom } of handoff.choices) {
        if (
          typeof folded === 'boolean' &&
          !(released && handoff === state.live && inheritedFrom !== undefined) &&
          saved.has(id) &&
          (inheritedFrom === undefined || inheritedFrom === saved.get(id)) &&
          unchanged(id, handoff.members)
        ) {
          pending.set(id, folded)
        }
      }
    }
  } catch {
    pending.clear()
  }
  return pending
}
