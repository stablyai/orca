import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { WorktreeCardProperty } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import {
  normalizeLegacyMobileLineageGroupKey,
  type MobileViewPatch,
  type MobileViewState,
  type WorkspaceViewSettings
} from '../../worktree/workspace-list/workspace-view-settings'

// Show the desired value until the desktop answers; a slow response is not a refusal.
export type PendingViewChange = { opId: number; sentAt: number } & (
  | { kind: 'view'; patch: MobileViewPatch; payload: WorkspaceViewSettings }
  | { kind: 'collapse'; key: string; collapsed: boolean }
)

export const PENDING_VIEW_CHANGE_STALE_MS = 10_000

export type PendingCardLayout = {
  client: RpcClient
  compact: boolean
  edits: Map<WorktreeCardProperty, boolean>
}

export function updatePendingLayout(layout: PendingCardLayout, compact: boolean): void {
  if (layout.compact !== compact) {
    layout.edits.clear()
    layout.compact = compact
  }
}

export function toggleCardPropertyPatch(
  { worktreeCardProperties: current }: MobileViewState,
  property: WorktreeCardProperty,
  edits?: PendingCardLayout['edits']
): MobileViewPatch {
  const show = !current.includes(property)
  edits?.set(property, show)
  return {
    worktreeCardProperties: show ? [...current, property] : current.filter((p) => p !== property)
  }
}

// A property toggled while the layout was saving takes precedence over its preset.
export function cardPresetEdits(
  preset: readonly WorktreeCardProperty[],
  edits: ReadonlyMap<WorktreeCardProperty, boolean>
): MobileViewPatch | null {
  if (!edits.size) {
    return null
  }
  const properties = new Set(preset)
  for (const [property, show] of edits) {
    if (show) {
      properties.add(property)
    } else {
      properties.delete(property)
    }
  }
  return properties.size === preset.length && preset.every((p) => properties.has(p))
    ? null
    : { worktreeCardProperties: [...properties] }
}

export function applyViewPatch(view: MobileViewState, patch: MobileViewPatch): MobileViewState {
  return { ...view, ...patch, filters: { ...view.filters, ...patch.filters } }
}

export function applyCollapse(
  view: MobileViewState,
  key: string,
  collapsed: boolean
): MobileViewState {
  const rest = view.collapsedGroups.filter((candidate) => candidate !== key)
  return { ...view, collapsedGroups: collapsed ? [...rest, key] : rest }
}

export function withPendingViewChanges(
  view: MobileViewState,
  pending: readonly PendingViewChange[],
  rawCollapsedGroups?: readonly string[]
): MobileViewState {
  return pending.reduce((current, change) => {
    if (change.kind === 'view') {
      return applyViewPatch(current, change.patch)
    }
    const normalized = normalizeLegacyMobileLineageGroupKey(change.key)
    if (
      normalized !== change.key &&
      !change.collapsed &&
      rawCollapsedGroups?.includes(normalized)
    ) {
      return current
    }
    return applyCollapse(current, normalized, change.collapsed)
  }, view)
}

function writesOf(change: PendingViewChange): Map<string, (ui: WorkspaceViewSettings) => boolean> {
  if (change.kind === 'collapse') {
    return new Map([
      [
        `collapse:${change.key}`,
        (ui) => (ui.collapsedGroups?.includes(change.key) ?? false) === change.collapsed
      ]
    ])
  }
  return new Map(
    Object.entries(change.payload).map(([field, value]) => [
      field,
      (ui) => JSON.stringify(new Map(Object.entries(ui)).get(field)) === JSON.stringify(value)
    ])
  )
}

export function addPendingViewChange(
  pending: readonly PendingViewChange[],
  change: PendingViewChange
): PendingViewChange[] {
  const writes = writesOf(change)
  return [
    ...pending.filter((earlier) => [...writesOf(earlier).keys()].some((key) => !writes.has(key))),
    change
  ]
}

// Judge only changes sent before the read; later overlapping writes belong to the newer change.
export function reconcilePendingViewChanges(
  pending: readonly PendingViewChange[],
  ui: WorkspaceViewSettings,
  sentByOpId: number
): PendingViewChange[] {
  return pending.filter((change, index) => {
    if (change.opId > sentByOpId) {
      return true
    }
    const later = new Set(pending.slice(index + 1).flatMap((next) => [...writesOf(next).keys()]))
    return [...writesOf(change)].some(([key, holds]) => !later.has(key) && !holds(ui))
  })
}
