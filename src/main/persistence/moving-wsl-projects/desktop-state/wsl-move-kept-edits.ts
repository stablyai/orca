/** Unsaved texts older moves never brought to the host: the rows kept here are their only copy. */
import { createHash } from 'node:crypto'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  WSL_MOVE_CUTOVER_PHASES,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveKeptEdit } from '../../../../shared/wsl-move/wsl-move-kept-edit'
import type { PersistedOpenFile } from '../../../../shared/workspace-session/workspace-session-state-types'
import { unsavedDraftFiles } from '../../../../shared/workspace-session/repeated-editor-files'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { getRepoIdFromWorktreeId, splitWorktreeId } from '../../../../shared/worktree/id'
import type { Store } from '../../loading-store/store'
import { isHostBoundOpenFile } from '../../migrating-orcad-catalog/source/worktrees/orcad-source-draft-rename'
import {
  listWslMoveCutoverChain,
  scanWslMoveCutovers
} from '../cutover-recovery/wsl-move-cutover-journal'
import { wslMoveRewriteScope } from './wsl-move-rewrite-scope'
import { wslMoveDesktopRewriteContext } from './wsl-move-rewrite-step'
import { isHostSessionSeeded } from './wsl-move-unsaved-edits'

/** `file` as its host names it: the same file with the same text always gets the same id. */
export function wslMoveKeptEditId(environmentId: string, file: PersistedOpenFile): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        environmentId,
        file.worktreeId,
        file.runtimeEnvironmentId ?? null,
        file.externalSshTargetId ?? null,
        file.filePath,
        file.dirtyDraftContent
      ])
    )
    .digest('hex')
    .slice(0, 32)
}

const hasReachedHost = (cutover: WslMoveCutover): boolean =>
  isHostSessionSeeded(cutover) ||
  WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) >=
    WSL_MOVE_CUTOVER_PHASES.indexOf('client-rewritten')

function projectNameOf({ manifest }: WslMoveCutover, owner: string): string {
  const { repositories, folderWorkspaces } = manifest.payload
  const workspaceId = normalizeWorkspaceSessionKeyToWorkspaceId(owner)
  const repoId = getRepoIdFromWorktreeId(workspaceId)
  const parsed = parseWorkspaceKey(owner)
  const folderId = parsed?.type === 'folder' ? parsed.folderWorkspaceId : workspaceId
  return (
    repositories.find(({ id }) => id === repoId)?.displayName ??
    folderWorkspaces.find(({ id }) => id === folderId)?.name ??
    ''
  )
}

/**
 * Reads only this computer's files. `editsHandedOver`: whether that move brought its edits along;
 * `stayedTextHandedOver`: whether a workspace that stayed has since given its own to the host.
 */
export function listWslMoveKeptEdits(
  profile: Pick<Store, 'getWorkspaceSession'>,
  userDataPath: string,
  editsHandedOver: (environmentId: string, migrationId: string) => boolean,
  stayedTextHandedOver: (cutover: WslMoveCutover, owner: string) => boolean = () => false
): WslMoveKeptEdit[] {
  const distros = new Set(scanWslMoveCutovers(userDataPath).map(({ journalKey }) => journalKey))
  const newestFirst = [...distros]
    .flatMap((journalKey) => listWslMoveCutoverChain(userDataPath, journalKey).toReversed())
    .map((cutover) => ({
      cutover,
      scope: wslMoveRewriteScope(wslMoveDesktopRewriteContext(userDataPath, cutover))
    }))
  const kept = new Map<string, WslMoveKeptEdit>()
  const session = profile.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
  for (const [owner, files] of Object.entries(session.openFilesByWorktree ?? {})) {
    // Only the newest move of a project counts: an older one's texts went along or were replaced.
    const move = newestFirst.find(({ scope }) => scope.inScope(owner))
    if (!move || !hasReachedHost(move.cutover)) {
      continue
    }
    const { cutover, scope } = move
    const environmentId = cutover.destinationEnvironmentId
    const isHandedOver = editsHandedOver(environmentId, cutover.migrationId)
    const worktreeId = scope.worktreeId(owner)
    // On a network share or in another distro: the project moved without it, and nothing shows it now.
    const hasStayed =
      worktreeId === owner && isWindowsAbsolutePathLike(splitWorktreeId(owner)?.worktreePath ?? '')
    const isGone = hasStayed ? stayedTextHandedOver(cutover, owner) : isHandedOver
    for (const text of unsavedDraftFiles(files)) {
      const isHostBound = isHostBoundOpenFile(text)
      const keepsItsPath = hasStayed || isHostBound
      if (!text.dirtyDraftContent || (isGone && !isHostBound)) {
        continue
      }
      const file = keepsItsPath
        ? { ...text, worktreeId }
        : {
            ...text,
            worktreeId,
            filePath: scope.path(text.filePath),
            relativePath: text.relativePath.replaceAll('\\', '/'),
            runtimeEnvironmentId: environmentId
          }
      const id = wslMoveKeptEditId(environmentId, file)
      const projectName = projectNameOf(cutover, owner)
      kept.set(id, { id, projectName, environmentId, file })
    }
  }
  return [...kept.values()]
}
