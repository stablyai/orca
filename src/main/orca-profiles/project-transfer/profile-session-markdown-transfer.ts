import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  ownedEditorFileId,
  savedFrontmatterOverrides
} from '#shared/workspace-session/workspace-session-pane-ownership'

type OwnerProjection = {
  mapOwnerKey: (ownerKey: string) => string | null
  mapWorktreeId: (worktreeId: string) => string
}

export function mapMarkdownFrontmatterVisible(
  source: WorkspaceSessionState,
  projection: OwnerProjection
): Record<string, boolean> {
  const next: Record<string, boolean> = {}
  const overrides = savedFrontmatterOverrides(source)
  if (overrides.size === 0) {
    return next
  }
  const sourceToDestination = buildMarkdownFrontmatterIdMap(source.openFilesByWorktree, projection)
  for (const [sourceFileId, { visible, worktreeId }] of overrides) {
    const destinationId = sourceToDestination.get(sourceFileId)
    if (destinationId && (!worktreeId || projection.mapOwnerKey(worktreeId))) {
      next[destinationId] = visible
    }
  }
  return next
}

/** Null marks IDs claimed by multiple transferred files; never guess visibility ownership. */
export function buildMarkdownFrontmatterIdMap(
  filesByOwner: WorkspaceSessionState['openFilesByWorktree'] | undefined,
  projection: OwnerProjection
): ReadonlyMap<string, string | null> {
  const result = new Map<string, string | null>()
  for (const [sourceOwnerKey, files] of Object.entries(filesByOwner ?? {})) {
    if (!projection.mapOwnerKey(sourceOwnerKey)) {
      continue
    }
    for (const file of files) {
      const destinationId = ownedEditorFileId(
        file.filePath,
        projection.mapWorktreeId(file.worktreeId),
        file.runtimeEnvironmentId
      )
      // The session key may be scoped to a host. Editor IDs use the file's own worktree.
      for (const sourceWorktreeId of new Set([sourceOwnerKey, file.worktreeId])) {
        const candidates = markdownFileIdCandidates(
          file.filePath,
          sourceWorktreeId,
          file.runtimeEnvironmentId
        )
        for (const sourceId of candidates) {
          const mapped = sourceId === file.filePath ? file.filePath : destinationId
          const existing = result.get(sourceId)
          result.set(sourceId, existing === undefined || existing === mapped ? mapped : null)
        }
      }
    }
  }
  return result
}

/** IDs hydration can assign before runtime data loads. */
export function markdownFileIdCandidates(
  filePath: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined
): ReadonlySet<string> {
  return new Set([filePath, ownedEditorFileId(filePath, worktreeId, runtimeEnvironmentId)])
}
