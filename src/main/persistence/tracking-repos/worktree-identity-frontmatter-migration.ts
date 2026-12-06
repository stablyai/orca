import { ownedEditorFileId } from '../../../shared/workspace-session/workspace-session-pane-ownership'
import type { PersistedOpenFile } from '../../../shared/workspace-session/workspace-session-state-types'

export function moveSourceFrontmatterVisibility(
  visible: Record<string, boolean> | undefined,
  sourceFiles: PersistedOpenFile[],
  movedFileId: (id: string) => string
): Record<string, boolean> | undefined {
  const sourceFileIds = new Set(
    sourceFiles.flatMap((file) => [
      file.filePath,
      ownedEditorFileId(file.filePath, file.worktreeId, file.runtimeEnvironmentId)
    ])
  )
  const movedId = (id: string): string => (sourceFileIds.has(id) ? movedFileId(id) : id)
  const entries = Object.entries(visible ?? {})
  return entries.some(([id]) => movedId(id) !== id)
    ? Object.fromEntries(entries.map(([id, shown]) => [movedId(id), shown]))
    : undefined
}
