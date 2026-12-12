import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'

export type RestoredEditorOwnerMigration = {
  fileId: string
  targetWorktreeId: string
  targetRelativePath: string
  targetExecutionHostId: ExecutionHostId
  targetRuntimeEnvironmentId: string | null
  targetOperationProvenance: EditorFileOperationProvenance
  /** Clears cross-workspace preview read-only status when moving to a writable holding workspace. */
  clearReadOnly?: true
}

export type RestoredEditorOwnerResult =
  | { ok: true; fileId: string }
  | { ok: false; reason: 'collision' | 'owner-changed' | 'stale' }
