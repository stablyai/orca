import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
import type { WindowFolds } from '#shared/window-ownership/window-claims'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import {
  announceSettledFolds,
  clearSettlements,
  committedChanges,
  onSettledFolds,
  type Finished,
  type FoldSettlement
} from './bot-folder-settlement'
import type { BotFolder } from './bot-sidebar-folders'

// Only main publishes. A native UI update can arrive late or never arrive at all.
const key = `${BOT_FOLDER_KEY}.handoff`
const reset = JSON.stringify({ sent: [], reset: true })
type Members = readonly (readonly [string, string])[]
type Choice = { id: string; folded: boolean; inheritedFrom?: boolean; clickedAt?: number }
type Handoff = { members: Members; choices: Choice[] }
type Departure = { transfer: string; handoff?: Handoff; manual?: string[] }
type Publication = { live?: Handoff; sent: Departure[]; latest?: string; invalid?: Set<string> }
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

function publish(restarting = false, settled: Finished[] = []): void {
  compactDepartures()
  try {
    if (restarting) {
      localStorage.setItem(key, reset)
    } else if (live || sent.length || latest) {
      localStorage.setItem(key, JSON.stringify({ live, sent, latest }))
    } else {
      localStorage.removeItem(key)
    }
    clearSettlements()
  } catch {
    // Never keep an older intent if the new one could not be written.
    try {
      localStorage.removeItem(key)
    } catch {
      // Storage is unavailable.
    }
    announceSettledFolds(settled, sent)
  }
}

export function shareBotFolderFolds(
  folders: readonly BotFolder[],
  toggles: ReadonlyMap<string, { folded: boolean; clickedAt?: number }>,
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
      const toggle = toggles.get(id)
      choices.push({
        id,
        folded,
        inheritedFrom: toggle ? undefined : saved,
        clickedAt: toggle?.clickedAt
      })
    }
  }
  const settled: Finished[] = []
  for (const entry of sent) {
    if (entry.manual) {
      const previous = entry.manual
      entry.manual = entry.manual.filter((id) => toggles.has(id))
      if (previous.length !== entry.manual.length) {
        settled.push({
          transfer: entry.transfer,
          finished: previous.filter((id) => !toggles.has(id)),
          pending: [...entry.manual, ...(entry.handoff?.choices.map(({ id }) => id) ?? [])]
        })
      }
    }
  }
  live = choices.length ? { members: botFolderMembers(folders), choices } : undefined
  publish(false, settled)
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

// Older host ids have no capture time. The timestamp only excludes a later click.
function laterClick(transfer: string | undefined, clickedAt: number | undefined): boolean {
  return clickedAt !== undefined && clickedAt > Number(transfer?.split(':')[2])
}

/** Main can receive the move first and release the pending choices before the recipient runs. */
export function snapshotBotFolderHandoff(
  transfer: string | undefined,
  leaving?: ReadonlySet<string>,
  workspaces?: readonly string[],
  candidates?: WindowFolds['pendingBotFolderFolds']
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
    const captured = new Map(candidates)
    const manual = live?.choices.flatMap(({ id, inheritedFrom, clickedAt }) =>
      inheritedFrom === undefined &&
      (!leaving || leaving.has(id)) &&
      (!laterClick(transfer, clickedAt) || captured.has(id))
        ? [id]
        : []
    )
    if (handoff || manual?.length) {
      const owners = workspaces ?? [...(choices ?? []).map(({ id }) => id), ...(manual ?? [])]
      forgetDepartures(owners)
      receivers.set(transfer, new Set(owners))
    }
    latest = transfer
    sent.push({ transfer, handoff, manual: manual?.length ? manual : undefined })
    const pending = [...(manual ?? []), ...(choices?.map(({ id }) => id) ?? [])]
    const finished = [...captured.keys()].filter(
      (id) => (!leaving || leaving.has(id)) && !pending.includes(id)
    )
    if (finished.length) {
      publish(false, [{ transfer, pending, finished }])
      return
    }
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
          (choice.clickedAt === undefined || Number.isFinite(choice.clickedAt)) &&
          (choice.inheritedFrom === undefined || typeof choice.inheritedFrom === 'boolean')
      ))
  )
}

function publication(record?: string | null): Publication | undefined {
  try {
    const raw = record ?? localStorage.getItem(key)
    const state: Publication | undefined = raw ? JSON.parse(raw) : undefined
    if (
      !Array.isArray(state?.sent) ||
      !validHandoff(state.live) ||
      (state.latest !== undefined && typeof state.latest !== 'string')
    ) {
      return undefined
    }
    const invalid = new Set<string>()
    const entries = state.sent.filter((entry) => {
      if (typeof entry?.transfer !== 'string') {
        return false
      }
      const valid =
        validHandoff(entry.handoff) &&
        (entry.manual === undefined ||
          (Array.isArray(entry.manual) && entry.manual.every((id) => typeof id === 'string')))
      if (!valid) {
        invalid.add(entry.transfer)
      }
      return valid
    })
    return { ...state, sent: entries, invalid }
  } catch {
    return undefined
  }
}

type Reception = {
  transfer: string
  ids: Set<string>
  candidates?: ReadonlyMap<string, boolean | undefined>
  displayed?: ReadonlyMap<string, boolean>
  refresh: (ids: ReadonlySet<string>, settled: boolean, source?: 'commit' | 'reset') => void
}
// Folders from one departure can arrive separately via another window.
const receiving = new Set<Reception>()
let settlements: BroadcastChannel | undefined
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

export function botFolderOrigin(
  id: string,
  transfer: string,
  candidate?: boolean
): Origins[number] {
  return candidate === undefined ? [id, transfer] : [id, transfer, candidate]
}

export function receivingBotFolderOrigins(): Origins {
  return [
    ...awaitingOwnership,
    ...[...receiving].flatMap(({ transfer, ids, candidates }) =>
      [...ids].map((id) => botFolderOrigin(id, transfer, candidates?.get(id)))
    )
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
  finishWaiting()
  return removed
}

export function stopReceivingBotFolds(id?: string): void {
  const keep = (active: string) => id !== undefined && id !== active
  awaitingOwnership = awaitingOwnership.filter(([folder]) => keep(folder))
  retainReceivingBotFolds(keep)
}

function departure(state: Publication | undefined, transfer: string): Departure | undefined {
  const exact = state?.sent.find((entry) => entry?.transfer === transfer)
  if (exact || typeof state?.latest !== 'string' || state.invalid?.has(transfer)) {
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

function finishWaiting(): void {
  if (!receiving.size) {
    window.removeEventListener('storage', changed)
    settlements?.close()
    settlements = undefined
  }
}

function settleUnavailable(
  { transfer, pending, saved }: FoldSettlement,
  local: ReadonlyMap<string, boolean>
): void {
  const settled = new Map(saved)
  for (const reception of receiving) {
    if (reception.transfer !== transfer) {
      continue
    }
    const done = new Set(
      [...reception.ids].filter((id) => {
        if (pending.includes(id)) {
          return false
        }
        if (settled.has(id)) {
          // A successful write may still be propagating to this renderer.
          return local.get(id) === settled.get(id)
        }
        return reception.candidates?.get(id) === undefined && !reception.displayed?.has(id)
      })
    )
    if (done.size) {
      done.forEach((id) => reception.ids.delete(id))
      reception.refresh(done, true, 'reset')
      if (!reception.ids.size) {
        receiving.delete(reception)
      }
    }
  }
  finishWaiting()
}

function changed(event: StorageEvent): void {
  if (event.key !== key && event.key !== BOT_FOLDER_KEY) {
    return
  }
  const changes = event.key === BOT_FOLDER_KEY ? committedChanges(event) : undefined
  const state = changes ? undefined : publication(event.newValue)
  for (const reception of receiving) {
    const released = departure(state, reception.transfer)
    if (changes) {
      const active = new Set(
        [...reception.ids].filter(
          (id) => changes.has(id) && changes.get(id) === reception.candidates?.get(id)
        )
      )
      if (!active.size) {
        continue
      }
      active.forEach((id) => reception.ids.delete(id))
      reception.refresh(active, true, 'commit')
    } else if (!state && event.oldValue && event.newValue === null) {
      // Main removed a preview it could no longer publish. Its layout write can still succeed.
      reception.refresh(reception.ids, false)
    } else {
      if (!released && event.newValue !== reset) {
        continue
      }
      const active = new Set(reception.ids)
      settle(reception.ids, released)
      reception.refresh(
        active,
        active.size !== reception.ids.size,
        event.newValue === reset ? 'reset' : undefined
      )
    }
    if (!reception.ids.size) {
      receiving.delete(reception)
    }
  }
  finishWaiting()
}

// Chromium can deliver ownership IPC before it propagates main's storage writes to this renderer.
export function followBotFolderHandoff(
  transfer: string,
  ids: Set<string>,
  refresh: Reception['refresh'],
  displayed?: ReadonlyMap<string, boolean>,
  candidates?: Reception['candidates']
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
      settlements = onSettledFolds(settleUnavailable)
    }
    receiving.add({ transfer, ids, refresh, displayed, candidates })
    if (!state) {
      settlements?.postMessage(transfer)
    }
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
      for (const { id, folded, inheritedFrom, clickedAt } of handoff.choices) {
        if (
          !laterClick(transfer, clickedAt) &&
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
