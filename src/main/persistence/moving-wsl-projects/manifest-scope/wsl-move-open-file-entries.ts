import type { OrcadMigrationCatalogPayload } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import type { PersistedOpenFile } from '../../../../shared/workspace-session/workspace-session-state-types'
import { editorFileKey } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'

/** A file opened as `C:\…\a.ts` and `C:/…/a.ts` is one path on the host, so it gets one entry there. */
export function withOneEntryPerOpenFile(
  payload: OrcadMigrationCatalogPayload
): OrcadMigrationCatalogPayload {
  const { dormantState } = payload
  const saved = dormantState?.workspaceSession
  if (!dormantState || !saved?.openFilesByWorktree) {
    return payload
  }
  const openFilesByWorktree = Object.fromEntries(
    Object.entries(saved.openFilesByWorktree).map(([owner, files]) => [
      owner,
      oneEntryPerOpenFile(files)
    ])
  )
  const workspaceSession = { ...saved, openFilesByWorktree }
  return { ...payload, dormantState: { ...dormantState, workspaceSession } }
}

export function oneEntryPerOpenFile(files: readonly PersistedOpenFile[]): PersistedOpenFile[] {
  const kept = new Map<string, PersistedOpenFile>()
  for (const file of files) {
    const key = editorFileKey(file)
    const first = kept.get(key)
    // A preview tab is replaced by the next file opened; a tab the user kept must not be.
    if (!first || (first.isPreview && !file.isPreview)) {
      kept.set(key, file)
    }
  }
  return [...kept.values()]
}
