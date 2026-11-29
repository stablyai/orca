// The held-key preview as an external store: the Projects viewport reads it through
// useSidebarWorkspacePreview's own state, the Bots section's rows subscribe here so the same
// previewed row highlights during key-repeat.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getActiveSidebarWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  matchesSidebarWorkspaceOrigin,
  type SidebarKeyboardPreview
} from './worktree-keyboard-cycle'

let preview: SidebarKeyboardPreview | null = null
const listeners = new Set<() => void>()

export function setSidebarKeyboardPreview(next: SidebarKeyboardPreview | null): void {
  if (preview === next) {
    return
  }
  preview = next
  for (const listener of listeners) {
    listener()
  }
}

export function readSidebarKeyboardPreview(): SidebarKeyboardPreview | null {
  return preview
}

export function subscribeSidebarKeyboardPreview(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export type PreviewedWorkspaceIdentity = {
  worktreeId: string
  executionHostId: ExecutionHostId | null
}

/** Resolve the previewed identity only while the origin workspace that started the hold is still open. */
export function resolveSidebarKeyboardPreviewIdentity(
  currentPreview: SidebarKeyboardPreview | null,
  activeWorktreeId: string | null,
  activeExecutionHostId: ExecutionHostId | null
): PreviewedWorkspaceIdentity | null {
  if (!matchesSidebarWorkspaceOrigin(currentPreview, activeWorktreeId, activeExecutionHostId)) {
    return null
  }
  return { worktreeId: currentPreview.worktreeId, executionHostId: currentPreview.executionHostId }
}

/** The previewed row's identity while the workspace the hold started from is still the open one. */
export function useSidebarKeyboardPreviewIdentity(): PreviewedWorkspaceIdentity | null {
  const previewState = useSyncExternalStore(
    subscribeSidebarKeyboardPreview,
    readSidebarKeyboardPreview
  )
  const activeWorktreeId = useAppStore((s) =>
    s.activeView === 'tasks' || s.activeView === 'activity'
      ? null
      : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  const activeExecutionHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId ?? null)
  return resolveSidebarKeyboardPreviewIdentity(
    previewState,
    activeWorktreeId,
    activeExecutionHostId
  )
}
