import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { AppState } from '../../types'
import type { PersistedUIWriteBaseline } from './persisted-ui-write-baseline'

const SECONDARY_SYNC_PRESERVED_BASELINE_FIELDS = [
  'rightSidebarOpen',
  'rightSidebarWidth',
  'rightSidebarExplorerView',
  'activityBarPosition',
  'sidebarOpen',
  'sidebarWidth',
  'markdownTocPanelWidth',
  'combinedDiffFileTreeWidth',
  'groupBy',
  'sortBy',
  'showSleepingWorkspaces',
  'alwaysShowDefaultBranchWorkspace',
  'hideDefaultBranchWorkspace',
  'hideAutomationGeneratedWorkspaces',
  'hideCliCreatedWorkspaces',
  'hideDetachedHeadWorkspaces',
  'hideWorkspacesFromOtherDevices'
] as const satisfies readonly (keyof PersistedUIWriteBaseline)[]

type BaselineChromeField = (typeof SECONDARY_SYNC_PRESERVED_BASELINE_FIELDS)[number]

type SecondarySyncHydratedTarget = Pick<
  AppState,
  BaselineChromeField | 'rightSidebarTab' | 'collapsedGroups' | 'statusBarVisible'
>

function copyBaselineChromeField<K extends BaselineChromeField>(
  target: Pick<AppState, BaselineChromeField>,
  source: Pick<AppState, BaselineChromeField>,
  field: K
): void {
  target[field] = source[field]
}

/**
 * Keep a secondary window's per-window chrome fields isolated during `ui:stateChanged` sync hydration.
 * Baseline-backed fields pull from the prior baseline (when available) so pending unsaved local edits
 * remain dirty and still flush on the debounce timer.
 */
export function preserveSecondaryWindowChromeOnSync(
  hydrated: SecondarySyncHydratedTarget,
  state: Pick<
    AppState,
    | BaselineChromeField
    | 'rightSidebarTab'
    | 'collapsedGroups'
    | 'statusBarVisible'
    | 'persistedUIWriteBaseline'
  >,
  source: 'startup' | 'sync' | 'startup-fallback'
): void {
  if (source !== 'sync' || isMainWindow()) {
    return
  }
  const baseline = state.persistedUIWriteBaseline
  const fieldSource = baseline ?? state
  for (const field of SECONDARY_SYNC_PRESERVED_BASELINE_FIELDS) {
    copyBaselineChromeField(hydrated, fieldSource, field)
  }
  hydrated.rightSidebarTab =
    baseline && baseline.rightSidebarTab !== 'search'
      ? baseline.rightSidebarTab
      : state.rightSidebarTab
  hydrated.collapsedGroups = state.collapsedGroups
  hydrated.statusBarVisible = state.statusBarVisible
}
