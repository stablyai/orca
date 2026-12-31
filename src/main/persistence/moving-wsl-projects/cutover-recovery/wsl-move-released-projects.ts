import { listWslMoveCutovers, writeWslMoveCutover } from './wsl-move-cutover-journal'
import { wslMoveRowKey, type WslMoveRowRef } from './wsl-move-retained-source'

/**
 * Gives some of a finished move's projects back to be re-taken, newest or not: the signed manifest
 * keeps them and `released` takes them out of the move's scope. Its other projects stay moved.
 */
export function releaseWslMoveCutoverProjects(
  userDataPath: string,
  migrationId: string,
  refs: readonly WslMoveRowRef[]
): void {
  const record = listWslMoveCutovers(userDataPath).find(
    (entry) => entry.migrationId === migrationId
  )
  if (!record) {
    throw new Error('wsl_move_record_missing')
  }
  const { scopeRepoIds, scopeFolderWorkspaceIds } = record.manifest.source
  const given = new Set(refs.map(wslMoveRowKey))
  // In manifest order, so the record reads the same whichever Move gave a project back.
  const releasedOf = (kind: WslMoveRowRef['kind'], scope: readonly string[], before?: string[]) =>
    scope.filter((id) => before?.includes(id) || given.has(wslMoveRowKey({ kind, id })))
  writeWslMoveCutover(userDataPath, {
    ...record,
    updatedAt: new Date().toISOString(),
    released: {
      repoIds: releasedOf('repo', scopeRepoIds, record.released?.repoIds),
      folderWorkspaceIds: releasedOf(
        'folder',
        scopeFolderWorkspaceIds,
        record.released?.folderWorkspaceIds
      )
    }
  })
}
