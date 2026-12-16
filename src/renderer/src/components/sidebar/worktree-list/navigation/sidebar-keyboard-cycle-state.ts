// What the Previous/Next workspace shortcut and both sidebar sections must read alike: the workspace
// a step starts from, whether Bots is in the sidebar, and a held key's preview.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getActiveSidebarWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  isSidebarCycleOriginCurrent,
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
  state: Pick<AppState, 'sidebarBody' | 'settings' | 'orcaProfileAuthStatus'>
): boolean {
  return (
    !isSecondaryAppWindow() &&
    (state.sidebarBody ?? 'workspaces') !== 'agents' &&
    selectBotsEnabled(state)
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

/** A held Previous/Next key's preview: the row it is on, and the workspace the hold started from. */
export type SidebarKeyboardPreview = {
  worktreeId: string
  executionHostId: ExecutionHostId
  botEntryKey?: string
  from: SidebarCycleOrigin
}

let keyboardPreview: SidebarKeyboardPreview | null = null
const previewListeners = new Set<() => void>()

export function setSidebarKeyboardPreview(next: SidebarKeyboardPreview | null): void {
  if (keyboardPreview === next) {
    return
  }
  keyboardPreview = next
  previewListeners.forEach((listener) => listener())
}

function subscribePreview(listener: () => void): () => void {
  previewListeners.add(listener)
  return () => previewListeners.delete(listener)
}

// A valid preview elsewhere suppresses the open row without changing on every repeat.
const elsewhere = Object.freeze({ worktreeId: null, executionHostId: null, botEntryKey: undefined })

export function useSidebarKeyboardPreview(): SidebarKeyboardPreview | null {
  return usePreviewSelection((preview) => preview)
}

export function useRowKeyboardPreview(
  includes: ((preview: SidebarKeyboardPreview) => boolean) | null
): SidebarKeyboardPreview | typeof elsewhere | null {
  return usePreviewSelection((preview) =>
    !preview || !includes ? null : includes(preview) ? preview : elsewhere
  )
}

function usePreviewSelection<T>(select: (preview: SidebarKeyboardPreview | null) => T): T {
  const worktreeId = useAppStore(selectSidebarCycleOrigin)
  const executionHostId = useAppStoreKey(
    'activeWorkspaceExecutionHostId',
    (activeWorkspaceExecutionHostId) => activeWorkspaceExecutionHostId ?? null
  )
  const read = (): T =>
    select(
      keyboardPreview &&
        isSidebarCycleOriginCurrent(keyboardPreview.from, { worktreeId, executionHostId })
        ? keyboardPreview
        : null
    )
  return useSyncExternalStore(subscribePreview, read, read)
}
