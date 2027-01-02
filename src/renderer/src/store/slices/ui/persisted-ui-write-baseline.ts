import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { ActivityBarPosition } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { persistedUIValuesEqual } from '../../../../../shared/collections/persisted-ui-equality'

/** Capture hydrated baseline and persist only locally changed fields: shared desktop/web/mobile UI snapshots otherwise overwrite peers’ disjoint updates (STA-5781). */
export type PersistedUIWriteBaseline = {
  gitGraphFiltersByWorktree?: PersistedUIState['gitGraphFiltersByWorktree']
  sidebarWidth: number
  sidebarOpen: boolean
  rightSidebarOpen: boolean
  rightSidebarTab: PersistedUIState['rightSidebarTab']
  rightSidebarExplorerView: PersistedUIState['rightSidebarExplorerView']
  rightSidebarWidth: number
  rightSidebarWidthByPanel?: PersistedUIState['rightSidebarWidthByPanel']
  activityBarOrder: string[]
  activityBarBotOrder: string[]
  activityBarHidden: string[]
  activityBarPosition: ActivityBarPosition
  markdownTocPanelWidth: number
  combinedDiffFileTreeWidth: number
  groupBy: PersistedUIState['groupBy']
  sortBy: PersistedUIState['sortBy']
  projectOrderBy: PersistedUIState['projectOrderBy']
  showSleepingWorkspaces: boolean
  workspaceHostScope: PersistedUIState['workspaceHostScope']
  visibleWorkspaceHostIds: PersistedUIState['visibleWorkspaceHostIds']
  hideDefaultBranchWorkspace: boolean
  hideAutomationGeneratedWorkspaces: boolean
  hideCliCreatedWorkspaces: boolean
  hideDetachedHeadWorkspaces: boolean
  hideWorkspacesFromOtherDevices: boolean
  hidePoppedOutWorkspaces: boolean
  alwaysShowDefaultBranchWorkspace: boolean
  explorerDisplayRootByWorktree: Record<string, string>
  showDotfilesByWorktree: Record<string, boolean>
  notificationsMutedByWorktree: Record<string, boolean>
  filterRepoIds: readonly string[]
  acknowledgedAgentsByPaneKey: Record<string, number>
  activityClearedAtByPaneKey: Record<string, number>
  manuallyUnreadTurnsByPaneKey: Record<string, number>
}

// Require exhaustive Record coverage; keyof arrays validate members but silently omit new fields, losing persistence (ui-state-schema-parity.ts).
const PERSISTED_UI_WRITE_BASELINE_FIELD_SET = {
  gitGraphFiltersByWorktree: true,
  sidebarWidth: true,
  sidebarOpen: true,
  rightSidebarOpen: true,
  rightSidebarTab: true,
  rightSidebarExplorerView: true,
  rightSidebarWidth: true,
  rightSidebarWidthByPanel: true,
  activityBarPosition: true,
  activityBarOrder: true,
  activityBarBotOrder: true,
  activityBarHidden: true,
  markdownTocPanelWidth: true,
  combinedDiffFileTreeWidth: true,
  groupBy: true,
  sortBy: true,
  projectOrderBy: true,
  showSleepingWorkspaces: true,
  workspaceHostScope: true,
  visibleWorkspaceHostIds: true,
  hideDefaultBranchWorkspace: true,
  hideAutomationGeneratedWorkspaces: true,
  hideCliCreatedWorkspaces: true,
  hideDetachedHeadWorkspaces: true,
  hideWorkspacesFromOtherDevices: true,
  hidePoppedOutWorkspaces: true,
  alwaysShowDefaultBranchWorkspace: true,
  explorerDisplayRootByWorktree: true,
  showDotfilesByWorktree: true,
  notificationsMutedByWorktree: true,
  filterRepoIds: true,
  acknowledgedAgentsByPaneKey: true,
  activityClearedAtByPaneKey: true,
  manuallyUnreadTurnsByPaneKey: true
} satisfies Record<keyof PersistedUIWriteBaseline, true>

export const PERSISTED_UI_WRITE_BASELINE_FIELDS = Object.keys(
  PERSISTED_UI_WRITE_BASELINE_FIELD_SET
) as readonly (keyof PersistedUIWriteBaseline)[]

/** A hydrated mirror: the write baseline plus the workspace choices a bot page's panel stands in for. */
type PersistedUIWriteSource = PersistedUIWriteBaseline & {
  appRailPreview?: { sidebarOpen: boolean } | null
  rightSidebarOpenBeforeBots?: boolean | null
  rightSidebarTabBeforeBots?: PersistedUIState['rightSidebarTab'] | null
}

/** A bot page's panel and tab are not the workspace choice; persist the choice they stand in for. */
function persistedFieldValue(
  source: PersistedUIWriteSource,
  field: keyof PersistedUIWriteBaseline
): unknown {
  if (field === 'sidebarOpen') {
    return source.appRailPreview?.sidebarOpen ?? source.sidebarOpen
  }
  if (field === 'rightSidebarOpen') {
    return source.rightSidebarOpenBeforeBots ?? source.rightSidebarOpen
  }
  if (field === 'rightSidebarTab') {
    return source.rightSidebarTabBeforeBots ?? source.rightSidebarTab
  }
  return source[field]
}

/** Pick the writer-owned fields off a hydrated mirror (a structural superset). */
export function capturePersistedUIWriteBaseline(
  mirror: PersistedUIWriteSource
): PersistedUIWriteBaseline {
  const captured = {} as Record<string, unknown>
  for (const field of PERSISTED_UI_WRITE_BASELINE_FIELDS) {
    captured[field] = persistedFieldValue(mirror, field)
  }
  return captured as PersistedUIWriteBaseline
}

export function createPersistedUIWriteSelector() {
  let previous: PersistedUIWriteBaseline | undefined
  return (state: PersistedUIWriteSource): PersistedUIWriteBaseline => {
    if (previous) {
      for (const field of PERSISTED_UI_WRITE_BASELINE_FIELDS) {
        if (!Object.is(previous[field], persistedFieldValue(state, field))) {
          previous = capturePersistedUIWriteBaseline(state)
          break
        }
      }
    } else {
      previous = capturePersistedUIWriteBaseline(state)
    }
    return previous
  }
}

function shallowRecordEqual(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  const aKeys = Object.keys(a)
  return aKeys.length === Object.keys(b).length && aKeys.every((key) => Object.is(a[key], b[key]))
}

function stringArrayEqual(a: readonly string[], b: readonly string[]): boolean {
  return a === b || (a.length === b.length && a.every((value, i) => value === b[i]))
}

/** Compares collection fields by value so hydration does not produce redundant persistence writes from new identities. */
function writeFieldEqual(field: keyof PersistedUIWriteBaseline, a: unknown, b: unknown): boolean {
  if (field === 'gitGraphFiltersByWorktree') {
    // Same equality as hydration, so a key-order-only difference is never unsaved.
    return persistedUIValuesEqual(a, b)
  }
  if (
    field === 'filterRepoIds' ||
    field === 'activityBarOrder' ||
    field === 'activityBarBotOrder' ||
    field === 'activityBarHidden'
  ) {
    return stringArrayEqual(a as readonly string[], b as readonly string[])
  }
  if (field === 'visibleWorkspaceHostIds') {
    return a === b || (Array.isArray(a) && Array.isArray(b) && stringArrayEqual(a, b))
  }
  if (
    field === 'rightSidebarWidthByPanel' ||
    field === 'explorerDisplayRootByWorktree' ||
    field === 'showDotfilesByWorktree' ||
    field === 'notificationsMutedByWorktree' ||
    field === 'acknowledgedAgentsByPaneKey' ||
    field === 'activityClearedAtByPaneKey' ||
    field === 'manuallyUnreadTurnsByPaneKey'
  ) {
    return shallowRecordEqual(
      a as Record<string, unknown> | undefined,
      b as Record<string, unknown> | undefined
    )
  }
  return Object.is(a, b)
}

/** Fields whose current mirror value diverges from the baseline, valued from the mirror. */
export function diffPersistedUIWriteFields(
  current: PersistedUIWriteBaseline,
  baseline: PersistedUIWriteBaseline
): Partial<PersistedUIWriteBaseline> {
  const changed = {} as Record<string, unknown>
  for (const field of PERSISTED_UI_WRITE_BASELINE_FIELDS) {
    if (!writeFieldEqual(field, current[field], baseline[field])) {
      changed[field] = current[field]
    }
  }
  return changed as Partial<PersistedUIWriteBaseline>
}

/** Build wire patch key-by-key for excess-property checks; spreads could send renamed store fields and make strict paired UiUpdate reject all fields. */
export function persistedUIWriteFieldsToWireUpdate(
  fields: Partial<PersistedUIWriteBaseline>
): Partial<PersistedUIState> {
  const update: Partial<PersistedUIState> = {}
  for (const field of PERSISTED_UI_WRITE_BASELINE_FIELDS) {
    if (!(field in fields)) {
      continue
    }
    if (field === 'showSleepingWorkspaces') {
      // The mirror keeps the positive form; the durable file keeps the hide form.
      update.hideSleepingWorkspaces = fields.showSleepingWorkspaces !== true
    } else if (field === 'filterRepoIds') {
      // Copy readonly store arrays at mutable main wire boundary; keep selector identity guarantees local.
      update.filterRepoIds = [...(fields.filterRepoIds ?? [])]
    } else {
      assignSameNameWireField(
        update,
        field,
        fields[field] as PersistedUIWriteBaseline[typeof field]
      )
    }
  }
  return update
}

type SameNameWriteField = Exclude<
  keyof PersistedUIWriteBaseline,
  'showSleepingWorkspaces' | 'filterRepoIds'
>

// Compile-check nonspecial mirror fields against wire names/types so renames or drift cannot silently break persistence.
type MisassignableWireField = {
  [K in SameNameWriteField]: PersistedUIWriteBaseline[K] extends PersistedUIState[K] ? never : K
}[SameNameWriteField]
const assertSameNameFieldsAssignable: MisassignableWireField extends never ? true : never = true
void assertSameNameFieldsAssignable

function assignSameNameWireField<K extends SameNameWriteField>(
  update: Partial<PersistedUIState>,
  field: K,
  value: PersistedUIWriteBaseline[K]
): void {
  ;(update as Record<SameNameWriteField, unknown>)[field] = value
}

/** Panel keys whose values differ between a write snapshot and the baseline, including dropped keys. */
export function changedPanelWidthKeys(
  widths: Readonly<Record<string, number>> | undefined,
  baseline: Readonly<Record<string, number>> | undefined
): string[] {
  const panels = new Set([...Object.keys(widths ?? {}), ...Object.keys(baseline ?? {})])
  return [...panels].filter((panel) => widths?.[panel] !== baseline?.[panel])
}

/** A paired web client persists only the widths that differ from the acknowledged baseline. While a
 *  width write is in flight that baseline has not folded it, so a second delta could omit a panel
 *  restored to its previous width and ordered acknowledgements would fold both snapshots. Desktop
 *  windows replace the whole record, so they keep writing while the earlier write settles. */
export function panelWidthWriteWaitsForSettlement(
  changed: Partial<PersistedUIWriteBaseline>,
  inFlightCounts: Partial<Record<keyof PersistedUIWriteBaseline, number>>,
  pairedWebClient: boolean
): boolean {
  return (
    pairedWebClient &&
    changed.rightSidebarWidthByPanel !== undefined &&
    (inFlightCounts.rightSidebarWidthByPanel ?? 0) > 0
  )
}

/** Holds back only the panel widths of a paired web write while a width write is in flight; the
 *  other fields in the same batch still persist. The settle handlers reschedule the trailing diff,
 *  which computes the width delta against the folded baseline once the acknowledgement lands. */
export function deferPanelWidthsWhileInFlight(
  changed: Partial<PersistedUIWriteBaseline>,
  inFlightCounts: Partial<Record<keyof PersistedUIWriteBaseline, number>>,
  pairedWebClient: boolean
): { changed: Partial<PersistedUIWriteBaseline>; deferred: boolean } {
  if (!panelWidthWriteWaitsForSettlement(changed, inFlightCounts, pairedWebClient)) {
    return { changed, deferred: false }
  }
  const { rightSidebarWidthByPanel: _deferredWidths, ...remaining } = changed
  return { changed: remaining, deferred: true }
}

/** Hydration starts from the incoming width map and overlays only the panels edited locally since the
 *  previous baseline. Panels owned by an in-flight write keep their local value even when the user
 *  flipped them back to the baseline value (that diff is empty), so an echo cannot revive the sent
 *  width before the trailing write restores it. */
export function reconcilePersistedPanelWidths(
  incoming: Readonly<Record<string, number>> | undefined,
  local: Readonly<Record<string, number>> | undefined,
  previousBaseline: Readonly<Record<string, number>> | undefined,
  inFlightPanels: Readonly<Record<string, number>> | undefined
): Record<string, number> {
  const merged: Record<string, number> = { ...(incoming ?? {}) }
  if (previousBaseline === undefined) {
    return merged
  }
  const panels = new Set([...Object.keys(local ?? {}), ...Object.keys(previousBaseline)])
  for (const panel of panels) {
    const width = local?.[panel]
    if (width !== previousBaseline[panel] || (inFlightPanels?.[panel] ?? 0) > 0) {
      if (width === undefined) {
        delete merged[panel]
      } else {
        merged[panel] = width
      }
    }
  }
  return merged
}

/** Reconciliation result that reuses the current map when the merged value equals it, so a sync
 *  changing no width keeps the reference and does not restart the persisted-write debounce. */
export function reconciledPanelWidthsKeepingReference(
  incoming: Readonly<Record<string, number>> | undefined,
  local: Readonly<Record<string, number>> | undefined,
  previousBaseline: Readonly<Record<string, number>> | undefined,
  inFlightPanels: Readonly<Record<string, number>> | undefined,
  current: Readonly<Record<string, number>>
): Record<string, number> {
  const reconciled = reconcilePersistedPanelWidths(
    incoming,
    local,
    previousBaseline,
    inFlightPanels
  )
  return persistedUIValuesEqual(reconciled, current)
    ? (current as Record<string, number>)
    : reconciled
}
