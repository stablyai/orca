import {
  ownedEditorFileId,
  savedFrontmatterOverrides
} from '#shared/workspace-session/workspace-session-pane-ownership'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { RestoredFiles } from '../hydration/restored-session-files'

export function resolveHydratedEditorFrontmatter(
  session: WorkspaceSessionState,
  { openFiles, fileIds, fileIdMigrationsByWorktree }: RestoredFiles,
  keptFileIds: ReadonlySet<string>
): Record<string, boolean> {
  const overrides = savedFrontmatterOverrides(session)
  if (overrides.size === 0) {
    return {}
  }

  const targets = new Map<string, string>()
  for (const file of openFiles) {
    const { id, filePath, worktreeId } = file
    if (file.mode !== 'edit' || keptFileIds.has(id)) {
      continue
    }
    const exact = overrides.get(id)
    if (exact && (!exact.worktreeId || exact.worktreeId === worktreeId)) {
      targets.set(id, id)
    }
    const alias =
      id === filePath
        ? ownedEditorFileId(filePath, worktreeId, file.runtimeEnvironmentId)
        : filePath
    if (overrides.get(alias)?.worktreeId === worktreeId && !targets.has(alias)) {
      targets.set(alias, id)
    }
  }

  // A live path belongs to one file. Only unclaimed IDs need collision-based migration.
  const pending = new Set<string>()
  for (const [id, entry] of overrides) {
    if (!entry.worktreeId && !fileIds.has(id)) {
      pending.add(id)
    }
  }
  for (const migrations of Object.values(fileIdMigrationsByWorktree)) {
    if (pending.size === 0) {
      break
    }
    for (const from of pending.size < migrations.size ? pending : migrations.keys()) {
      const to = migrations.get(from)
      if (to && pending.has(from) && fileIds.has(to) && !keptFileIds.has(to)) {
        targets.set(from, to)
        pending.delete(from)
      }
    }
  }

  const restored = new Map<string, boolean>()
  for (const [from, { visible }] of overrides) {
    const to = targets.get(from)
    // An explicit current ID wins over an alias for the same file.
    if (to && (from === to || targets.get(to) !== to)) {
      restored.set(to, visible)
    }
  }
  return Object.fromEntries(restored)
}
