import { useLayoutEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { askSet } from '@/lib/bot-catalog-attention'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { createListenerSet } from '../../../../../../shared/collections/listener-set'
import type { FolderRow } from '../../folders/bot-sidebar-folders'

/** Device-local row preferences. Hidden bots keep their slots in the pin and folder orders. */
type BotPins = { keys: readonly string[]; folded: boolean; hidden?: readonly string[] }
const KEY = 'orca.botSidebarPins.v1'
const NONE: BotPins = { keys: [], folded: false }
const changes = createListenerSet()
let pins = NONE
let hydrated = false

/** The main window of the desktop app, never another window or the paired web app. */
export const canPin = (): boolean => isMainWindow() && !isPairedWebClientWindow()

function parse(raw: string): BotPins | null {
  try {
    const { keys, folded, hidden } = JSON.parse(raw)
    if (keys.every((key: unknown) => typeof key === 'string')) {
      const saved: BotPins = { keys: [...new Set<string>(keys)], folded: folded === true }
      if (Array.isArray(hidden) && hidden.every((key) => typeof key === 'string')) {
        saved.hidden = hidden
      }
      return saved
    }
  } catch {}
  return null
}

function load(): void {
  try {
    const raw = localStorage.getItem(KEY)
    pins = (raw && parse(raw)) || NONE
    changes.notify()
  } catch {}
}

/** Loads saved pins once per window. For effects and commands, never a render. */
export function hydrateBotPins(): void {
  if (!hydrated && canPin()) {
    hydrated = true
    window.addEventListener('storage', ({ key }) => (key === null || key === KEY) && load())
    load()
  }
}

/** From memory only, so a render never waits on storage. */
export const readBotPins = (): BotPins => pins
export const isBotPin = (id: string): boolean => askSet(pins.keys).has(id)
export const isSidebarBotHidden = (id: string, saved = pins): boolean =>
  !!saved.hidden?.length && askSet(saved.hidden).has(id)

export function useBotPins(enabled = true): BotPins {
  // Before paint, so saved pins never flash in after the list.
  useLayoutEffect(() => (enabled ? hydrateBotPins() : undefined), [enabled])
  return useSyncExternalStore(changes.subscribe, () => (enabled ? pins : NONE))
}

export function saveBotPins(
  edit: (saved: BotPins) => Partial<BotPins>,
  errorMessage?: string
): boolean {
  if (!canPin()) {
    return false
  }
  try {
    const raw = localStorage.getItem(KEY)
    const saved = raw ? parse(raw) : NONE
    if (raw && !saved) {
      localStorage.setItem(`${KEY}.invalid`, raw)
    }
    const next = { ...(saved ?? NONE), ...edit(saved ?? NONE) }
    localStorage.setItem(KEY, JSON.stringify(next))
    pins = next
    changes.notify()
    return true
  } catch {
    toast.error(
      errorMessage ?? translate('bots.pins.saveFailed', 'Could not save pins on this device.')
    )
    return false
  }
}

export function setSidebarBotHidden(id: string, hide: boolean): boolean {
  return saveBotPins(
    ({ hidden = [] }) => {
      const rest = hidden.filter((key) => key !== id)
      return { hidden: hide ? [...rest, id] : rest }
    },
    translate('bots.visibility.saveFailed', 'Could not save bot visibility on this device.')
  )
}

/** Pins or unpins, false when it could not be saved. `opens`: nothing is listed in Pinned yet. */
export function toggleBotPin(id: string, opens: boolean): boolean {
  const pinned = isBotPin(id)
  return saveBotPins(({ keys, folded }) => {
    const rest = keys.filter((key) => key !== id)
    return { keys: pinned ? rest : [...rest, id], folded: folded && !opens }
  })
}

/** Moves a pin among the listed ones. Pins a filter or an absent host hides keep their slots. */
export function moveBotPin(listed: readonly string[], id: string, to: number): boolean {
  const next = listed.filter((key) => key !== id).toSpliced(to, 0, id)
  const shown = new Set(listed)
  let index = 0
  return saveBotPins(({ keys }) => ({
    keys: keys.map((key) => (shown.has(key) ? next[index++]! : key))
  }))
}

type DropTarget = { folder?: string | null; relativeTo?: string; after?: boolean }
type PinDrop = { target: DropTarget; keys: readonly string[] }
/** A drop as released. `direct`: the pointer is on that row, not on a slot the drag fell back to. */
export type PinRelease = PinDrop & { grabbedId: string; direct: boolean }

/** Where a drop may land and what it moves, or null for nothing. A folder takes every key; beside a row, pins stay. */
export function resolvePinDrop({ target, keys, grabbedId, direct }: PinRelease): PinDrop | null {
  const { relativeTo } = target
  if (relativeTo === undefined) {
    return { target, keys }
  }
  const byPin = isBotPin(grabbedId)
  if (isBotPin(relativeTo)) {
    // An unpinned row has no place beside a pinned folder, so the folder's edge files it too.
    const files = direct && !byPin && relativeTo.startsWith('folder:')
    return files ? { target: { folder: relativeTo.slice('folder:'.length) }, keys } : null
  }
  // From a pin's own slot, the nearest loose row is not where the pointer is.
  const loose = direct || !byPin ? keys.filter((key) => !isBotPin(key)) : []
  return loose.length ? { target, keys: loose } : null
}

/** Whether a release still does the same, for a save that waited while pins could change. */
export function stillDrops(release: PinRelease, { target, keys }: PinDrop): boolean {
  const now = resolvePinDrop(release)
  return (
    now?.target.folder === target.folder &&
    now?.target.relativeTo === target.relativeTo &&
    now?.target.after === target.after &&
    now?.keys.join('\n') === keys.join('\n')
  )
}

/** Lists each pin once, above the rest. A pinned folder brings its open members, less those pinned themselves. */
export function arrangePins<T extends { id: string; kind: string }>(
  rows: readonly (T | FolderRow<T>)[],
  all: readonly T[],
  { keys, folded }: BotPins
) {
  const isFolder = (row: T | FolderRow<T>): row is FolderRow<T> => row.kind === 'folder'
  const byId = new Map([...all, ...rows.filter(isFolder)].map((row) => [row.id, row]))
  const listed = keys.filter((key) => byId.has(key))
  if (!listed.length) {
    return null
  }
  const own = new Set(listed)
  const pinned = listed.map((key) => byId.get(key)!)
  // Each bot and group once, whether pinned, in a pinned folder, or both.
  const reached = new Set(
    pinned.flatMap((row) => (isFolder(row) ? row.members.filter(({ id }) => !own.has(id)) : [row]))
  )
  const lifted = new Set([...own, ...[...reached].map(({ id }) => id)])
  const top = (folded ? [] : pinned).flatMap((row) =>
    isFolder(row) && !row.folder.folded
      ? [row, ...row.members.filter(({ id }) => !own.has(id))]
      : [row]
  )
  const shown = [...top, ...rows.filter(({ id }) => !lifted.has(id))]
  return {
    listed,
    own,
    folded,
    reached: [...reached],
    topCount: top.length,
    rows: shown,
    visible: shown.filter((row): row is T => !isFolder(row))
  }
}
