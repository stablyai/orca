// Expose latest main-framed workspaces for reopen checks without importing frame sync.

import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

type WorkspaceReader = (worktreeId: string) => PublishedWorkspaceLayout | null | undefined

let reader: WorkspaceReader | null = null

/** Set by the window's layout stream when it starts; the returned stop clears it if still current. */
export function provideLayoutFrameWorkspaces(next: WorkspaceReader): () => void {
  reader = next
  return () => {
    if (reader === next) {
      reader = null
    }
  }
}

/** Main's workspace in the latest frames, null when they hold none; undefined before a stream starts or once it closed. */
export function layoutFrameWorkspace(
  worktreeId: string
): PublishedWorkspaceLayout | null | undefined {
  return reader?.(worktreeId)
}
