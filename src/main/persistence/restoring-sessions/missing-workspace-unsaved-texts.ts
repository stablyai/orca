// A scan that leaves a workspace out proves no removal, so its unsaved texts stay saved until the window recovers them.

import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import {
  holdsUnsavedText,
  unsavedDraftFiles
} from '../../../shared/workspace-session/repeated-editor-files'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { HostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { wasWorkspaceRemovedInOrca } from '../../workspaces/removal/workspaces-removed-in-orca'

/** Whether a workspace a scan of its host left out keeps its texts; a paired host's are its own. */
export function keepsTextsWhenMissing(
  hostIdOf: (workspaceId: string) => ExecutionHostId | undefined
): (ownerKey: string) => boolean {
  return (ownerKey) => {
    const workspaceId = normalizeWorkspaceSessionKeyToWorkspaceId(ownerKey)
    const hostId = hostIdOf(workspaceId)
    return (
      hostId !== undefined &&
      parseExecutionHostId(hostId)?.kind !== 'runtime' &&
      !wasWorkspaceRemovedInOrca(hostId, workspaceId)
    )
  }
}

/** As `keepsTextsWhenMissing`; an id two hosts share names no single saved session. */
export function keepsTextsOfMissingTargets(
  repos: readonly Pick<Repo, 'id'>[],
  targets: readonly HostWorktreeTarget[]
): (ownerKey: string) => boolean {
  return keepsTextsWhenMissing((workspaceId) => {
    const repoId = getRepoIdFromWorktreeId(workspaceId)
    return repos.filter((repo) => repo.id === repoId).length === 1
      ? targets.find((target) => target.id === workspaceId)?.hostId
      : undefined
  })
}

/** Every unsaved text of a missing workspace; a paired server's copy is that server's to keep. */
function missingWorkspaceTexts(files: readonly PersistedOpenFile[]): PersistedOpenFile[] {
  return files
    .filter((file) => holdsUnsavedText(file) && !file.runtimeEnvironmentId)
    .map((file) => {
      const [text, ...strandedDrafts] = unsavedDraftFiles([file])
      return {
        ...text!,
        fromProjectMove: true,
        workspaceMissing: true,
        ...(strandedDrafts.length > 0 ? { strandedDrafts } : {})
      }
    })
}

/** `after` a removal of `ownerKeys` from `before`, with their unsaved texts put back. */
export function withMissingWorkspaceTexts(
  before: WorkspaceSessionState,
  after: WorkspaceSessionState,
  ownerKeys: Iterable<string>
): WorkspaceSessionState {
  const kept = [...ownerKeys].flatMap((key) => {
    const texts = missingWorkspaceTexts(before.openFilesByWorktree?.[key] ?? [])
    return texts.length > 0 ? [[key, texts] as const] : []
  })
  return kept.length === 0
    ? after
    : {
        ...after,
        openFilesByWorktree: { ...after.openFilesByWorktree, ...Object.fromEntries(kept) }
      }
}

/** Nothing is left to drop: a rescan must not rewrite the session. */
export function holdsOnlyMissingWorkspaceTexts(
  session: WorkspaceSessionState,
  ownerKey: string
): boolean {
  const files = session.openFilesByWorktree?.[ownerKey] ?? []
  return (
    files.length > 0 &&
    files.every((file) => file.workspaceMissing === true && holdsUnsavedText(file)) &&
    !session.tabsByWorktree?.[ownerKey] &&
    !session.unifiedTabs?.[ownerKey] &&
    !session.browserTabsByWorktree?.[ownerKey]
  )
}
