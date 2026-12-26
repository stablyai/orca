// Drafts stay on this desktop; commit retargets their host records and restore checks disk baselines.
import type { OrcadMigrationManifest } from '../../../../../shared/orcad-migration/orcad-migration-manifest'
import type { PersistedState } from '../../../../../shared/orca-profiles/persisted-state-types'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  foldRepeatedEditorFiles,
  unsavedDraftFiles
} from '../../../../../shared/workspace-session/repeated-editor-files'
import { EDITOR_DRAFT_FIELDS } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { omitStoredFields } from '../../../../../shared/workspace-layout/persistence/stored-record-fields'
import {
  createOrcadMigrationSourceScope,
  orcadMigrationOwnerMatchesScope,
  orcadMigrationPartitionScope,
  unqualifyOrcadMigrationOwnerKey
} from '../catalog/orcad-source-scope'
import { orcadMigrationSessionPartitions } from '../sessions/orcad-source-session-partitions'

/** One record per unsaved text, so a file may repeat. */
export type OrcadMigrationSourceDrafts = Record<string, PersistedOpenFile[]>

/** Whether another host owns this file or any unsaved text stranded on it. */
export function isHostBoundOpenFile(file: PersistedOpenFile): boolean {
  return (
    file.externalSshTargetId !== undefined ||
    Boolean(file.runtimeEnvironmentId) ||
    file.strandedDrafts?.some(isHostBoundOpenFile) === true
  )
}

export function collectOrcadMigrationSourceDrafts(
  state: PersistedState,
  manifest: Pick<OrcadMigrationManifest, 'source' | 'payload'>
): OrcadMigrationSourceDrafts {
  const sourceScope = createOrcadMigrationSourceScope({
    source: manifest.source,
    catalog: manifest.payload,
    repos: state.repos
  })
  // Prefer the host copy on duplicate files, matching app reads.
  const partitions = orcadMigrationSessionPartitions(state, sourceScope).sort(
    ([a], [b]) => Number(b === sourceScope.hostId) - Number(a === sourceScope.hostId)
  )
  const drafts = new Map<string, PersistedOpenFile[]>()
  for (const [partitionId, session] of partitions) {
    const scope = orcadMigrationPartitionScope(sourceScope, partitionId)
    for (const [ownerKey, files] of Object.entries(session.openFilesByWorktree ?? {})) {
      if (!orcadMigrationOwnerMatchesScope(ownerKey, scope)) {
        continue
      }
      const key = unqualifyOrcadMigrationOwnerKey(ownerKey)
      const texts = unsavedDraftFiles(files).filter((file) => !isHostBoundOpenFile(file))
      if (texts.length > 0) {
        const moved = texts.map((file) => ({ ...structuredClone(file), worktreeId: key }))
        drafts.set(key, [...(drafts.get(key) ?? []), ...moved])
      }
    }
  }
  return Object.fromEntries(drafts)
}

/** The drafts as files of the server, one record per file; their contents stay on this desktop. */
export function orcadMigrationDraftsOnServer(
  drafts: OrcadMigrationSourceDrafts,
  destinationEnvironmentId: string
): OrcadMigrationSourceDrafts {
  return Object.fromEntries(
    Object.entries(drafts).map(([key, files]) => [
      key,
      foldRepeatedEditorFiles(
        files.map((file) => ({ ...file, runtimeEnvironmentId: destinationEnvironmentId }))
      )
    ])
  )
}

/** Existing destination records win so discarded drafts cannot revive. */
export function withRenamedOrcadMigrationDrafts(
  destination: WorkspaceSessionState,
  drafts: OrcadMigrationSourceDrafts,
  destinationEnvironmentId: string
): WorkspaceSessionState | null {
  const openFilesByWorktree = { ...destination.openFilesByWorktree }
  let changed = false
  for (const [key, files] of Object.entries(
    orcadMigrationDraftsOnServer(drafts, destinationEnvironmentId)
  )) {
    const held = openFilesByWorktree[key] ?? []
    const heldPaths = new Set(held.map((file) => file.filePath))
    const added = files.filter((file) => !heldPaths.has(file.filePath))
    if (added.length > 0) {
      openFilesByWorktree[key] = [...held, ...added]
      changed = true
    }
  }
  return changed ? { ...destination, openFilesByWorktree } : null
}

/** Strip unsaved contents from the session sent to the server. */
export function withoutOrcadMigrationDrafts(session: WorkspaceSessionState): WorkspaceSessionState {
  if (!session.openFilesByWorktree) {
    return session
  }
  return {
    ...session,
    openFilesByWorktree: Object.fromEntries(
      Object.entries(session.openFilesByWorktree).map(([key, files]) => [
        key,
        files.map((file) => omitStoredFields(file, EDITOR_DRAFT_FIELDS))
      ])
    )
  }
}
