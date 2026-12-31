import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { holdsUnsavedText } from '#shared/workspace-session/repeated-editor-files'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import type { Store } from '../../loading-store/store'
import { getPersistedWorktreeOwnerId } from '../../restoring-sessions/session-worktree-ownership'

export type WorkspacesMustTravelStore = Pick<
  Store,
  'peekWorktreeMetaForHost' | 'getWorkspaceSession' | 'listAutomations'
>

/** Archived (its folder is gone on purpose), holding unsaved text, or named by an automation. */
export function workspacesThatMustTravel(
  store: WorkspacesMustTravelStore
): (worktreeId: string) => boolean {
  const { openFilesByWorktree } = store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
  const named = new Set([
    ...Object.entries(openFilesByWorktree ?? {}).flatMap(([key, files]) =>
      files.some(holdsUnsavedText) ? [getPersistedWorktreeOwnerId(key)] : []
    ),
    ...store
      .listAutomations()
      .flatMap(({ workspaceId }) =>
        workspaceId ? [normalizeWorkspaceSessionKeyToWorkspaceId(workspaceId)] : []
      )
  ])
  return (worktreeId) => {
    const meta = store.peekWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
    return named.has(worktreeId) || Boolean(meta?.isArchived || meta?.archivedCheckout)
  }
}
