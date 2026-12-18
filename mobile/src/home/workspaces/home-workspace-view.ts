import AsyncStorage from '@react-native-async-storage/async-storage'
import { WORKSPACE_ROW_FILTER_KEYS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import {
  applyDesktopViewSettings,
  buildWorkspaceViewSettingsUpdate,
  INITIAL_MOBILE_VIEW,
  withSupportedGroupBy,
  type MobileViewPatch,
  type MobileViewState,
  type WorkspaceViewSettings
} from '../../worktree/workspace-list/workspace-view-settings'

/** Home's workspace view: the desktop list's options, kept on this phone and never sent to a desktop. */
export type HomeWorkspaceView = Readonly<{
  view: MobileViewState
  /** Group by › Computer, which only a list spanning computers offers; the view's own groupBy waits beneath it. */
  groupByComputer: boolean
  /** Paired computers shown; null shows all. */
  visibleComputerIds: readonly string[] | null
}>

export const DEFAULT_HOME_WORKSPACE_VIEW: HomeWorkspaceView = {
  // Nothing here comes from a desktop, so the other-devices switch is the phone's to set.
  view: { ...INITIAL_MOBILE_VIEW, sharesOtherClientFilter: true },
  groupByComputer: false,
  visibleComputerIds: null
}

const HOME_WORKSPACE_VIEW_KEY = 'orca:homeWorkspaceView'

// Every field, so the stored copy is the whole view in the desktop's own shape.
const WHOLE_VIEW: MobileViewPatch = {
  groupBy: 'none',
  sortBy: 'recent',
  filters: Object.fromEntries(WORKSPACE_ROW_FILTER_KEYS.map((key) => [key, undefined])),
  projectOrderBy: 'manual',
  worktreeCardProperties: [],
  agentActivityDisplayMode: 'compact',
  collapsedGroups: [],
  workspaceStatuses: []
}

type StoredHomeWorkspaceView = {
  settings?: WorkspaceViewSettings
  compactWorktreeCards?: unknown
  groupByComputer?: unknown
  visibleComputerIds?: unknown
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

export async function loadHomeWorkspaceView(): Promise<HomeWorkspaceView> {
  try {
    const raw = await AsyncStorage.getItem(HOME_WORKSPACE_VIEW_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (!parsed || typeof parsed !== 'object') {
      return DEFAULT_HOME_WORKSPACE_VIEW
    }
    const stored: StoredHomeWorkspaceView = parsed
    const base = DEFAULT_HOME_WORKSPACE_VIEW.view
    const view = withSupportedGroupBy(
      stored.settings && typeof stored.settings === 'object'
        ? applyDesktopViewSettings(base, stored.settings)
        : base
    )
    return {
      view: {
        ...view,
        sharesOtherClientFilter: true,
        compactWorktreeCards: stored.compactWorktreeCards === true
      },
      groupByComputer: stored.groupByComputer === true,
      visibleComputerIds: isStringArray(stored.visibleComputerIds)
        ? stored.visibleComputerIds
        : null
    }
  } catch {
    return DEFAULT_HOME_WORKSPACE_VIEW
  }
}

export async function saveHomeWorkspaceView(value: HomeWorkspaceView): Promise<void> {
  const stored: StoredHomeWorkspaceView = {
    settings: buildWorkspaceViewSettingsUpdate(WHOLE_VIEW, value.view),
    compactWorktreeCards: value.view.compactWorktreeCards,
    groupByComputer: value.groupByComputer,
    visibleComputerIds: value.visibleComputerIds
  }
  await AsyncStorage.setItem(HOME_WORKSPACE_VIEW_KEY, JSON.stringify(stored))
}
