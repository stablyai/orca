import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
import type { WindowFolds } from '#shared/window-ownership/window-claims'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import type { BotFolder } from './bot-sidebar-folders'

// Only main publishes. A native UI update can arrive late or never arrive at all.
const key = `${BOT_FOLDER_KEY}.handoff`
const reset = JSON.stringify({ sent: [], reset: true })
type Members = readonly (readonly [string, string])[]
type Choice = { id: string; folded: boolean; inheritedFrom?: boolean }
type Handoff = { members: Members; choices: Choice[] }
type Departure = { transfer: string; handoff?: Handoff; manual?: string[] }
type Publication = { live?: Handoff; sent: Departure[]; latest?: string }
let latest: string | undefined
let live: Handoff | undefined
// Keep choices for the current ownership interval, independently of empty completion markers.
const recentCompletions = 32
let sent: Departure[] = []
const receivers = new Map<string, Set<string>>()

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

function compactDepartures(): void {
  const completed: Departure[] = []
  const active: Departure[] = []
  for (const entry of sent) {
    if (entry.handoff || entry.manual?.length) {
      active.push(entry)
    } else {
      receivers.delete(entry.transfer)
      completed.push(entry)
    }
  }
  sent = [...completed.slice(-recentCompletions), ...active]
}

function publish(restarting = false): void {
  compactDepartures()
  try {
    if (restarting) {
      localStorage.setItem(key, reset)
    } else if (live || sent.length || latest) {
      localStorage.setItem(key, JSON.stringify({ live, sent, latest }))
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
  for (const entry of sent) {
    if (entry.manual) {
      entry.manual = entry.manual.filter((id) => toggles.has(id))
    }
  }
  live = choices.length ? { members: botFolderMembers(folders), choices } : undefined
  publish()
  return pending
}

/** Returning to main or leaving again supersedes the previous ownership interval. */
function forgetDepartures(moved: readonly string[]): boolean {
  if (!receivers.size || !moved.length) {
    return false
  }
  let changed = false
  for (const entry of sent) {
    const remaining = receivers.get(entry.transfer)
    if (remaining) {
      for (const workspace of moved) {
        remaining.delete(workspace)
      }
      if (!remaining.size) {
        entry.handoff = undefined
        entry.manual = undefined
        changed = true
      }
    }
  }
  return changed
}

// Only main's own unretired, inherited choice needs a new writer on return.
export function returningBotFolderFold(
  transfer: string,
  workspace: string,
  { id, folded }: BotFolder,
  unchanged: ReturnType<typeof unchangedBotBranch>
): boolean | undefined {
  if (
    !receivers.get(transfer)?.has(workspace) ||
    live?.choices.some((choice) => choice.id === id && choice.inheritedFrom === undefined)
  ) {
    return undefined
  }
  const handoff = sent.find((entry) => entry.transfer === transfer)?.handoff
  const choice = handoff?.choices.find((item) => item.id === id)
  return handoff && choice?.inheritedFrom === folded && unchanged(id, handoff.members)
    ? choice.folded
    : undefined
}

export function releaseBotFolderDepartures(moved: readonly string[]): void {
  if (forgetDepartures(moved)) {
    publish()
  }
}

/** Main can receive the move first and release the pending choices before the recipient runs. */
export function snapshotBotFolderHandoff(
  transfer: string | undefined,
  leaving?: ReadonlySet<string>,
  workspaces?: readonly string[]
): void {
  if (!transfer) {
    live = undefined
    latest = undefined
    sent.length = 0
    receivers.clear()
  } else if (!sent.some((entry) => entry.transfer === transfer)) {
    const choices = live?.choices.filter(
      ({ id, inheritedFrom }) => inheritedFrom !== undefined && (!leaving || leaving.has(id))
    )
    const handoff = live && choices?.length ? { ...live, choices } : undefined
    const manual = live?.choices.flatMap(({ id, inheritedFrom }) =>
      inheritedFrom === undefined && (!leaving || leaving.has(id)) ? [id] : []
    )
    if (handoff || manual?.length) {
      const owners = workspaces ?? [...(choices ?? []).map(({ id }) => id), ...(manual ?? [])]
      forgetDepartures(owners)
      receivers.set(transfer, new Set(owners))
    }
    latest = transfer
    sent.push({ transfer, handoff, manual: manual?.length ? manual : undefined })
  }
  publish(!transfer)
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

function validHandoff(value: Handoff | undefined): boolean {
  return (
    value === undefined ||
    (Array.isArray(value?.members) &&
      value.members.every(
        (pair) =>
          Array.isArray(pair) && pair.length === 2 && pair.every((v) => typeof v === 'string')
      ) &&
      Array.isArray(value.choices) &&
      value.choices.every(
        (choice) =>
          typeof choice?.id === 'string' &&
          typeof choice.folded === 'boolean' &&
          (choice.inheritedFrom === undefined || typeof choice.inheritedFrom === 'boolean')
      ))
  )
}

function publication(): Publication | undefined {
  try {
    const raw = localStorage.getItem(key)
    const state: Publication | undefined = raw ? JSON.parse(raw) : undefined
    if (
      !Array.isArray(state?.sent) ||
      !validHandoff(state.live) ||
      (state.latest !== undefined && typeof state.latest !== 'string')
    ) {
      return undefined
    }
    state.sent = state.sent.filter(
      (entry) =>
        typeof entry?.transfer === 'string' &&
        validHandoff(entry.handoff) &&
        (entry.manual === undefined ||
          (Array.isArray(entry.manual) && entry.manual.every((id) => typeof id === 'string')))
    )
    return state
  } catch {
    return undefined
  }
}

type Reception = {
  transfer: string
  ids: Set<string>
  confirmed?: () => ReadonlySet<string>
  displayed?: ReadonlyMap<string, boolean>
  refresh: (ids: ReadonlySet<string>, settled: boolean) => void
  released: boolean
}
// Folders from one departure can arrive separately via another window.
const receiving = new Set<Reception>()
type Origins = NonNullable<WindowFolds['botFolderOrigins']>
let awaitingOwnership: Origins = []

export function deferBotFolderOrigins(origins: Origins): void {
  awaitingOwnership = origins
}

export function takeDeferredBotFolderOrigins(): Origins {
  const origins = awaitingOwnership
  awaitingOwnership = []
  return origins
}

export function receivingBotFolderOrigins(): (readonly [string, string])[] {
  return [
    ...awaitingOwnership,
    ...[...receiving].flatMap(({ transfer, ids }) => [...ids].map((id) => [id, transfer] as const))
  ]
}

export function retainReceivingBotFolds(
  keep: (id: string, transfer: string, displayed: boolean | undefined) => boolean
): boolean {
  if (!receiving.size) {
    return false
  }
  let removed = false
  for (const reception of receiving) {
    const { ids } = reception
    for (const id of ids) {
      if (!keep(id, reception.transfer, reception.displayed?.get(id))) {
        ids.delete(id)
        removed = true
      }
    }
    if (!ids.size) {
      receiving.delete(reception)
    }
  }
  if (!receiving.size) {
    window.removeEventListener('storage', changed)
  }
  return removed
}

export function stopReceivingBotFolds(id?: string): void {
  const keep = (active: string) => id !== undefined && id !== active
  awaitingOwnership = awaitingOwnership.filter(([folder]) => keep(folder))
  retainReceivingBotFolds(keep)
}

function departure(state: Publication | undefined, transfer: string): Departure | undefined {
  const exact = state?.sent.find((entry) => entry?.transfer === transfer)
  if (exact || typeof state?.latest !== 'string') {
    return exact
  }
  const [session, sequence] = transfer.split(':')
  const [current, latestSequence] = state.latest.split(':')
  return session === current && Number(sequence) <= Number(latestSequence)
    ? { transfer }
    : undefined
}

function settle(ids: Set<string>, released: Departure | undefined): void {
  for (const id of ids) {
    if (!released?.manual?.includes(id)) {
      ids.delete(id)
    }
  }
}

function changed(event: StorageEvent): void {
  if (event.key !== key && event.key !== BOT_FOLDER_KEY) {
    return
  }
  const state = publication()
  for (const reception of receiving) {
    const released = departure(state, reception.transfer)
    if (event.key === BOT_FOLDER_KEY) {
      if (released || reception.released || !reception.confirmed) {
        continue
      }
      const active = reception.ids.intersection(reception.confirmed())
      if (!active.size) {
        continue
      }
      active.forEach((id) => reception.ids.delete(id))
      reception.refresh(active, true)
    } else {
      if (!reception.released && !released && event.newValue !== reset) {
        continue
      }
      reception.released = true
      const active = new Set(reception.ids)
      settle(reception.ids, released)
      reception.refresh(active, active.size !== reception.ids.size)
    }
    if (!reception.ids.size) {
      receiving.delete(reception)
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
  refresh: (ids: ReadonlySet<string>, settled: boolean) => void,
  displayed?: ReadonlyMap<string, boolean>,
  confirmed?: () => ReadonlySet<string>
): void {
  if (!ids.size) {
    return
  }
  retainReceivingBotFolds((id) => !ids.has(id))
  const state = publication()
  const released = departure(state, transfer)
  if (released) {
    settle(ids, released)
  }
  if (ids.size) {
    if (!receiving.size) {
      window.addEventListener('storage', changed)
    }
    receiving.add({ transfer, ids, refresh, displayed, confirmed, released: Boolean(released) })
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
    const released = transfer ? departure(state, transfer) : undefined
    const unchanged = unchangedBotBranch(folders)
    const saved = new Map(folders.map(({ id, folded }) => [id, folded]))
    for (const handoff of [released?.handoff, state.live]) {
      if (!handoff) {
        continue
      }
      for (const { id, folded, inheritedFrom } of handoff.choices) {
        if (
          !(released && handoff === state.live && !released.manual?.includes(id)) &&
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
