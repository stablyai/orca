import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import type { FolderWorkspaceStartupRefusal } from '@/store/repos/repo-state'

export function revealFolderAfterStartupRefusal(
  result: FolderWorkspaceStartupRefusal,
  runtimeEnvironmentId: string | null
): 'created' | 'created-not-revealed' {
  let activation: ReturnType<typeof activateAndRevealFolderWorkspaceWithOutcome> | undefined
  try {
    activation = activateAndRevealFolderWorkspaceWithOutcome(result.createdFolderWorkspaceId, {
      executionHostId: result.executionHostId,
      runtimeEnvironmentId
    })
  } catch (error) {
    console.error('Failed to activate folder workspace after create:', error)
  }
  const revealed = activation && 'opened' in activation
  toast.warning(result.warning, {
    description:
      !activation || ('refused' in activation && !activation.refused.failureNotified)
        ? translate(
            'auto.hooks.useComposerState.createdFolderNotRevealed',
            'The folder was created. Refresh the workspace list to open it.'
          )
        : undefined
  })
  return revealed ? 'created' : 'created-not-revealed'
}
