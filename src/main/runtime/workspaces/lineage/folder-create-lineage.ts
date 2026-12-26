import type { ManagedWorktreeCreationHost } from '../creation/managed-worktree-creation-host'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { appendLineageDiagnosticComment } from '../../../../shared/workspace-lineage-policy'
import { handleWorktreeCreateLineageError } from './runtime-lineage-error'
import {
  withLineageProvenance,
  formatAmbiguousCwdParentMessage,
  type WorktreeLineageResolution,
  type WorktreeLineageInput
} from './runtime-worktree-lineage-resolution'

export function rootOnlyFolderLineage(
  resolution: WorktreeLineageResolution
): WorktreeLineageResolution {
  if (resolution.kind === 'none') {
    return resolution
  }
  return {
    kind: 'none',
    warnings: [
      {
        code: 'LINEAGE_PARENT_CONTEXT_MISSING',
        message:
          'Folder creation creates a root workspace. Use a supported reparent action after creation to set a parent.',
        details: { parentWorkspaceKey: resolution.parent.workspaceKey }
      }
    ]
  }
}

export async function resolveFolderCreation(
  lineage: ManagedWorktreeCreationHost['lineage'],
  args: RuntimeManagedWorktreeCreateArgs,
  repo: Repo,
  lineageInput: WorktreeLineageInput | undefined,
  restricted: boolean
) {
  const folderLineage = restricted
    ? await lineage.resolve(lineageInput, repo).catch((error: unknown) =>
        handleWorktreeCreateLineageError(error, lineageInput, {
          rootOnlyFolder: true,
          ambiguousCwdMessage: formatAmbiguousCwdParentMessage()
        })
      )
    : !args.botOwner || (!args.orchestrationProvenance && lineageInput?.orchestrationContext)
      ? await lineage.resolve(lineageInput, repo).catch(() => undefined)
      : undefined
  const root = restricted && folderLineage ? rootOnlyFolderLineage(folderLineage) : undefined
  return {
    root,
    request: withLineageProvenance(
      root ? { ...args, comment: appendLineageDiagnosticComment(args.comment, root) } : args,
      folderLineage
    )
  }
}
