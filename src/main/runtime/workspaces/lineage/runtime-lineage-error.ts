import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { WorkspaceSelectorAmbiguousError } from '../catalog/workspace-selector-candidates'
import { WorktreeIdRequiresFullPathError } from './worktree-id-requires-full-path-error'

export class RuntimeLineageError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
  }
}

export const LINEAGE_PARENT_AMBIGUOUS = 'LINEAGE_PARENT_AMBIGUOUS'

const PARENT_NOT_FOUND_NEXT_STEPS = [
  'Pass a valid --parent-worktree selector such as folder:<id>, worktree:<worktreeId>, id:<repo-id>::<path>, branch:<branch>, issue:<number>, path:<absolute-path>, name:<display-name>, or active/current.',
  'Retry with --no-parent for no parent.'
]

/** Why an explicit --parent-worktree failed, the same for create and set: several matches, or none. */
export function explicitParentError(error: unknown): RuntimeLineageError {
  if (error instanceof WorkspaceSelectorAmbiguousError) {
    return new RuntimeLineageError(LINEAGE_PARENT_AMBIGUOUS, error.message, error.data)
  }
  if (error instanceof Error && error.message === 'selector_ambiguous') {
    return new RuntimeLineageError(
      LINEAGE_PARENT_AMBIGUOUS,
      'More than one workspace matches the parent selector.',
      { nextSteps: ['Run `orca worktree ps --json` and pass the parent by identity:<key>.'] }
    )
  }
  return new RuntimeLineageError(
    'LINEAGE_PARENT_NOT_FOUND',
    error instanceof WorktreeIdRequiresFullPathError
      ? error.message
      : 'Parent selector was not found.',
    { nextSteps: PARENT_NOT_FOUND_NEXT_STEPS }
  )
}

export function assertFolderParent(lineage: RuntimeManagedWorktreeCreateArgs['lineage']): void {
  if (lineage?.crossStoreParent && !lineage.crossStoreParentInferredFrom) {
    throw new RuntimeLineageError(
      'LINEAGE_PARENT_CONTEXT_CONFLICT',
      "A folder workspace can't have a parent on another machine yet."
    )
  }
}

export async function handleCreateLineageError(error: unknown, folder: boolean, agent?: TuiAgent) {
  if (folder) {
    return { kind: 'none' as const, warnings: [], botOwner: undefined }
  }
  if (error instanceof RuntimeLineageError && error.code === LINEAGE_PARENT_AMBIGUOUS) {
    const { formatAmbiguousCwdParentMessage } =
      await import('./runtime-worktree-lineage-resolution')
    throw new RuntimeLineageError(error.code, formatAmbiguousCwdParentMessage(agent))
  }
  throw error
}
