import { screen } from 'electron'
import { cloneWindowChromeUIState } from '#shared/ui-chrome/window-chrome-ui-state'
import { isFullAppWindowKind, type FullAppWindowKind } from '../app-window-registry'
import { restorableWindowBounds } from '../presentation/remembered-window-bounds'
import type { WindowRect } from '../presentation/window-bounds-validation'
import {
  minimumSizeForAppWindowKind,
  type PersistedWindowDisplay,
  type PersistedWindowRecord,
  type PlannedPrimaryRestoreWindow,
  type PlannedRestoreWindow,
  type PlannedSecondaryRestoreWindow,
  type SecondaryAppWindowKind,
  type WindowRestoreFilter,
  type WindowRestorePlan
} from './window-list-types'

const KIND_RESTORE_RANK: Record<FullAppWindowKind, number> = {
  main: 0,
  project: 1,
  bot: 2,
  workspace: 3,
  tab: 4
}

type PlanWindowRestoreOptions = {
  filter?: WindowRestoreFilter
  supportedSecondaryKinds?: ReadonlySet<SecondaryAppWindowKind>
  platform?: NodeJS.Platform
  /** Display already occupied by a fullscreen primary window (for macOS one-fullscreen-per-display). */
  primaryFullScreenDisplayId?: number | null
  validateBounds?: (bounds: WindowRect | null, kind: FullAppWindowKind) => WindowRect | null
  resolveDisplay?: (bounds: WindowRect) => PersistedWindowDisplay | null
}

export function displayForBounds(bounds: WindowRect): PersistedWindowDisplay | null {
  try {
    const display = screen.getDisplayMatching(bounds)
    return {
      id: display.id,
      bounds: { ...display.bounds },
      scaleFactor: display.scaleFactor
    }
  } catch {
    return null
  }
}

type PrimaryPersistedRecord = PersistedWindowRecord & { readonly kind: 'main' }
type SecondaryPersistedRecord = PersistedWindowRecord & { readonly kind: SecondaryAppWindowKind }

type IndexedRecord = {
  readonly record: SecondaryPersistedRecord
  readonly index: number
  readonly rank: number
}

function compareIndexed(a: IndexedRecord, b: IndexedRecord): number {
  return a.rank - b.rank || a.index - b.index
}

/**
 * Order secondary windows parents-before-children: kind hierarchy plus explicit parentWindowKey edges.
 * A child whose parent was closed or pruned still restores on its own claim.
 */
function orderSecondariesParentsFirst(
  records: readonly SecondaryPersistedRecord[]
): SecondaryPersistedRecord[] {
  const items: IndexedRecord[] = records.map((record, index) => ({
    record,
    index,
    rank: KIND_RESTORE_RANK[record.kind]
  }))
  const byKey = new Map<string, IndexedRecord>()
  for (const item of items) {
    byKey.set(item.record.windowKey, item)
  }

  const inDegree = new Map<string, number>()
  const childrenByParent = new Map<string, IndexedRecord[]>()
  for (const item of items) {
    inDegree.set(item.record.windowKey, 0)
  }
  for (const item of items) {
    const parentKey = item.record.parentWindowKey
    if (!parentKey || parentKey === item.record.windowKey || !byKey.has(parentKey)) {
      continue
    }
    inDegree.set(item.record.windowKey, (inDegree.get(item.record.windowKey) ?? 0) + 1)
    const children = childrenByParent.get(parentKey)
    if (children) {
      children.push(item)
    } else {
      childrenByParent.set(parentKey, [item])
    }
  }

  const remaining = new Map(byKey)
  const ordered: SecondaryPersistedRecord[] = []
  while (remaining.size > 0) {
    let next: IndexedRecord | null = null
    for (const item of remaining.values()) {
      if (
        (inDegree.get(item.record.windowKey) ?? 0) === 0 &&
        (!next || compareIndexed(item, next) < 0)
      ) {
        next = item
      }
    }
    // Break any cycle deterministically by kind rank, then original order.
    if (!next) {
      for (const item of remaining.values()) {
        if (!next || compareIndexed(item, next) < 0) {
          next = item
        }
      }
    }
    if (!next) {
      break
    }
    remaining.delete(next.record.windowKey)
    ordered.push(next.record)
    for (const child of childrenByParent.get(next.record.windowKey) ?? []) {
      const key = child.record.windowKey
      inDegree.set(key, Math.max(0, (inDegree.get(key) ?? 0) - 1))
    }
  }
  return ordered
}

function defaultValidateBounds(
  bounds: WindowRect | null,
  kind: FullAppWindowKind
): WindowRect | null {
  return restorableWindowBounds(bounds, minimumSizeForAppWindowKind(kind), `${kind}-window`)
}

/**
 * Filter saved full windows to the restorable set, validate bounds against current displays with
 * `restorableWindowBounds`, enforce one native fullscreen per display on macOS, and order parents
 * before children.
 */
export function planWindowRestore(
  records: readonly PersistedWindowRecord[],
  options: PlanWindowRestoreOptions = {}
): WindowRestorePlan {
  const {
    filter,
    supportedSecondaryKinds,
    platform = process.platform,
    primaryFullScreenDisplayId = null,
    validateBounds = defaultValidateBounds,
    resolveDisplay = displayForBounds
  } = options

  const prunedKeys: string[] = []
  const seenKeys = new Set<string>()
  let primaryRecord: PrimaryPersistedRecord | null = null
  const secondaryRecords: SecondaryPersistedRecord[] = []

  for (const record of records) {
    const key = typeof record.windowKey === 'string' ? record.windowKey : ''
    if (key.trim().length === 0) {
      continue
    }
    if (!isFullAppWindowKind(record.kind) || (record.kind === 'main') !== (key === 'main')) {
      prunedKeys.push(key)
      continue
    }
    if (seenKeys.has(key)) {
      prunedKeys.push(key)
      continue
    }
    seenKeys.add(key)

    if (record.kind === 'main') {
      primaryRecord = { ...record, kind: 'main' }
      continue
    }
    const secondaryRecord: SecondaryPersistedRecord = { ...record, kind: record.kind }
    if (supportedSecondaryKinds && !supportedSecondaryKinds.has(secondaryRecord.kind)) {
      prunedKeys.push(key)
      continue
    }
    if (filter) {
      const verdict = filter(secondaryRecord)
      if (!verdict.restorable) {
        prunedKeys.push(key)
        continue
      }
      const nextKind = verdict.kind ?? secondaryRecord.kind
      if (supportedSecondaryKinds && !supportedSecondaryKinds.has(nextKind)) {
        prunedKeys.push(key)
        continue
      }
      secondaryRecords.push({
        ...secondaryRecord,
        kind: nextKind,
        ...('payload' in verdict ? { payload: verdict.payload } : {})
      })
      continue
    }
    secondaryRecords.push(secondaryRecord)
  }

  const orderedSecondaries = orderSecondariesParentsFirst(secondaryRecords)
  const fullScreenDisplayIds = new Set<number>()
  if (primaryFullScreenDisplayId !== null) {
    fullScreenDisplayIds.add(primaryFullScreenDisplayId)
  }

  const toPlanned = <Kind extends FullAppWindowKind>(
    record: PersistedWindowRecord & { readonly kind: Kind }
  ): PlannedRestoreWindow<Kind> => {
    const bounds = record.bounds ? validateBounds(record.bounds, record.kind) : null
    const display = bounds ? (resolveDisplay(bounds) ?? record.display) : null
    // Match the main window on Windows, including for detached workspaces and tabs.
    let fullScreen = platform !== 'win32' && record.fullScreen === true
    if (fullScreen) {
      if (bounds === null || display === null) {
        fullScreen = false
      } else if (platform === 'darwin' && fullScreenDisplayIds.has(display.id)) {
        // macOS cannot restore multiple native fullscreen spaces on the same display at launch.
        fullScreen = false
      } else {
        fullScreenDisplayIds.add(display.id)
      }
    }
    return {
      windowKey: record.windowKey,
      kind: record.kind,
      bounds,
      display,
      maximized: record.maximized === true,
      fullScreen,
      ...(record.parentWindowKey !== undefined ? { parentWindowKey: record.parentWindowKey } : {}),
      ...(Object.hasOwn(record, 'payload') && record.payload !== undefined
        ? { payload: record.payload }
        : {}),
      ...(record.ui ? { ui: cloneWindowChromeUIState(record.ui) } : {})
    }
  }

  const primary: PlannedPrimaryRestoreWindow | null = primaryRecord
    ? toPlanned(primaryRecord)
    : null
  const secondaries: PlannedSecondaryRestoreWindow[] = orderedSecondaries.map(toPlanned)

  return { primary, secondaries, prunedKeys }
}
