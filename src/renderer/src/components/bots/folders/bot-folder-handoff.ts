import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-tree'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import type { BotFolder } from './bot-sidebar-folders'

// Only main publishes. A native UI update can arrive late or never arrive at all.
const key = `${BOT_FOLDER_KEY}.handoff`
type Members = readonly (readonly [string, string])[]
type Choice = { id: string; folded: boolean; inheritedFrom?: boolean }
type Handoff = { members: Members; choices: Choice[] }
let live: Handoff | undefined
let sent: { transfer: string; handoff?: Handoff } | undefined
type Publication = { live?: Handoff; sent?: typeof sent }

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
    if (live || sent) {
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
export function snapshotBotFolderHandoff(transfer: string | undefined): void {
  if (!transfer) {
    live = undefined
  }
  // Manual writes stay live until they settle. Only inherited folds disappear on departure.
  const choices = live?.choices.filter(({ inheritedFrom }) => inheritedFrom !== undefined)
  const handoff = live && choices?.length ? { ...live, choices } : undefined
  sent = transfer ? { transfer, handoff } : undefined
  publish()
}

export function withdrawBotFolderHandoff(id: string): void {
  if (sent?.handoff?.choices.some((choice) => choice.id === id)) {
    sent.handoff.choices = sent.handoff.choices.filter((choice) => choice.id !== id)
    publish()
  }
}

function publication(): Publication | undefined {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : undefined
  } catch {
    return undefined
  }
}

let receiving: { ids: Set<string>; changed: (event: StorageEvent) => void } | undefined

export function stopReceivingBotFolds(id?: string): void {
  if (!receiving) {
    return
  }
  if (id !== undefined) {
    receiving.ids.delete(id)
    if (receiving.ids.size) {
      return
    }
  }
  window.removeEventListener('storage', receiving.changed)
  receiving = undefined
}

// Chromium can deliver ownership IPC before it propagates main's storage writes to this renderer.
export function followBotFolderHandoff(
  transfer: string,
  ids: Set<string>,
  refresh: (ids: ReadonlySet<string>) => void
): void {
  stopReceivingBotFolds()
  const settled = (state: Publication | undefined) =>
    state?.sent?.transfer === transfer &&
    !state.live?.choices?.some((choice) => ids.has(choice.id) && choice.inheritedFrom === undefined)
  if (!ids.size || settled(publication())) {
    return
  }
  const changed = (event: StorageEvent): void => {
    if (event.key !== key) {
      return
    }
    const state = publication()
    if (state?.sent?.transfer === transfer) {
      refresh(ids)
      if (settled(state)) {
        stopReceivingBotFolds()
      }
    }
  }
  receiving = { ids, changed }
  window.addEventListener('storage', changed)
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
    const released = transfer && state.sent?.transfer === transfer ? state.sent.handoff : undefined
    const unchanged = unchangedBotBranch(folders)
    const saved = new Map(folders.map(({ id, folded }) => [id, folded]))
    for (const handoff of [released, state.live]) {
      if (!handoff || !Array.isArray(handoff.members) || !Array.isArray(handoff.choices)) {
        continue
      }
      for (const { id, folded, inheritedFrom } of handoff.choices) {
        if (
          typeof folded === 'boolean' &&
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
