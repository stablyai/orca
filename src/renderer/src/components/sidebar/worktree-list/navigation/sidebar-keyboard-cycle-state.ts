// What the Previous/Next workspace shortcut and both sidebar sections must read alike: the workspace
// a step starts from, whether Bots is in the sidebar, and a held key's preview.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getActiveSidebarWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'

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
  return (state.sidebarBody ?? 'workspaces') !== 'agents' && selectBotsEnabled(state)
}

/** A held Previous/Next key's preview: the row it is on, and the workspace the hold started from. */
export type SidebarKeyboardPreview = {
  worktreeId: string
  executionHostId: ExecutionHostId
  fromWorktreeId: string | null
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

const readPreview = (): SidebarKeyboardPreview | null => keyboardPreview

/** The held key's preview while it still holds: another input switching workspaces mid-hold voids it. */
export function useSidebarKeyboardPreview(): SidebarKeyboardPreview | null {
  const preview = useSyncExternalStore(subscribePreview, readPreview, readPreview)
  const origin = useAppStore(selectSidebarCycleOrigin)
  return preview?.fromWorktreeId === origin ? preview : null
}
