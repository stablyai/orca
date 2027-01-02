// What the Previous/Next workspace shortcut and both sidebar sections must read alike: the workspace
// a step starts from, whether Bots is in the sidebar, and a held key's preview.
import { useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { AppState } from '@/store/types'
import { sidebarSectionVisibility } from '../../sidebar-section-visibility'
import { selectSidebarShowingAgents } from '@/lib/activity-center-enabled'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import {
  isProjectWindow,
  isSecondaryAppWindow,
  isSecondarySidebarWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { PROJECTS_SECTION_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getActiveSidebarWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import { createListenerSet } from '#shared/collections/listener-set'
import {
  isSidebarCycleOriginCurrent,
  type PendingSidebarPreviewOrigin,
  type SidebarCycleOrigin
} from './sidebar-section-keyboard-cycle'

/** The workspace card shown as selected, and so where a step starts; full-page Tasks/Activity select none. */
export function selectSidebarCycleOrigin(
  state: Pick<AppState, 'activeView' | 'activeWorkspaceKey' | 'activeWorktreeId'>
): string | null {
  return state.activeView === 'tasks' || state.activeView === 'activity'
    ? null
    : getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
}

/** The sidebar lists Bots, so Projects can be folded; known before the lazy Bots section mounts. */
export function selectSidebarBotsShown(
  state: Pick<AppState, 'sidebarBody' | 'settings' | 'orcaProfileAuthStatus'> &
    Partial<Pick<AppState, 'appRailIntroStage'>>
): boolean {
  return (
    !isSecondaryAppWindow() &&
    !selectSidebarShowingAgents(state) &&
    sidebarSectionVisibility(state.settings, selectBotsEnabled(state)).bots
  )
}

/** Project and workspace windows have a foldable Projects header even without Bots. */
export function selectSidebarProjectsShown(
  state: Parameters<typeof selectSidebarBotsShown>[0] & Pick<AppState, 'collapsedGroups'>
): boolean {
  if (!isSecondaryAppWindow() && !selectSidebarShowingAgents(state)) {
    const { projects, bots } = sidebarSectionVisibility(state.settings, selectBotsEnabled(state))
    return projects && (!bots || !state.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY))
  }
  return (
    !state.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY) ||
    !(isProjectWindow() || isSecondarySidebarWindow())
  )
}

export function readSidebarCycleOrigin(
  state: Parameters<typeof selectSidebarCycleOrigin>[0] &
    Pick<AppState, 'activeWorkspaceExecutionHostId'>
): SidebarCycleOrigin {
  return {
    worktreeId: selectSidebarCycleOrigin(state),
    executionHostId: state.activeWorkspaceExecutionHostId ?? null
  }
}

export function readPendingSidebarPreviewOrigin(
  state: Parameters<typeof readSidebarCycleOrigin>[0] & Parameters<typeof selectFrontTab>[0],
  origin: SidebarCycleOrigin = readSidebarCycleOrigin(state)
): PendingSidebarPreviewOrigin {
  return {
    ...origin,
    frontTabId: selectFrontTab(state)?.id ?? null
  }
}

export function useSidebarCycleOrigin(): SidebarCycleOrigin {
  return useAppStoreFields(
    ['activeView', 'activeWorkspaceKey', 'activeWorktreeId', 'activeWorkspaceExecutionHostId'],
    useShallow(readSidebarCycleOrigin)
  )
}

/** A held Previous/Next key's preview: the row it is on, and the workspace the hold started from. */
export type SidebarKeyboardPreview = {
  worktreeId: string
  executionHostId: ExecutionHostId
  botEntryKey?: string
  standaloneChatEntryKey?: string
  from: SidebarCycleOrigin
}

let keyboardPreview: SidebarKeyboardPreview | null = null
const previewListeners = createListenerSet()

export function setSidebarKeyboardPreview(next: SidebarKeyboardPreview | null): void {
  if (keyboardPreview === next) {
    return
  }
  keyboardPreview = next
  previewListeners.notify()
}

// A valid preview elsewhere suppresses the open row without changing on every repeat.
const elsewhere = Object.freeze({
  worktreeId: null,
  executionHostId: null,
  botEntryKey: undefined,
  standaloneChatEntryKey: undefined
})

export function useSidebarKeyboardPreview(
  origin: SidebarCycleOrigin
): SidebarKeyboardPreview | null {
  return usePreviewSelection(origin, (preview) => preview)
}

export function useRowKeyboardPreview(
  includes: ((preview: SidebarKeyboardPreview) => boolean) | null
): SidebarKeyboardPreview | typeof elsewhere | null {
  return usePreviewSelection(useSidebarCycleOrigin(), (preview) =>
    !preview || !includes ? null : includes(preview) ? preview : elsewhere
  )
}

function usePreviewSelection<T>(
  origin: SidebarCycleOrigin,
  select: (preview: SidebarKeyboardPreview | null) => T
): T {
  const read = (): T =>
    select(
      keyboardPreview && isSidebarCycleOriginCurrent(keyboardPreview.from, origin)
        ? keyboardPreview
        : null
    )
  return useSyncExternalStore(previewListeners.subscribe, read, read)
}
