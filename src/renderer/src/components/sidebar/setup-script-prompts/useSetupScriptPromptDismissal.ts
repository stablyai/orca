import { useCallback } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
import { isSetupScriptPromptDismissed } from '@/runtime/repo-hooks/setup-script-prompt'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { getEphemeralVmCheckoutIdentity } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import { isRepoOnCatalogHost } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { buildSetupScriptPromptActionTelemetry } from '../../../../../shared/workspace-setup/setup-script-telemetry'
import type { SetupScriptPromptState } from './setup-script-prompt-render-state'

export function useSetupScriptPromptDismissal(input: {
  activeRepo: Repo | null
  activeWorktree: Pick<Worktree, 'id' | 'repoId'> | null
  activeRepoHostIdentity: string | null
  editedSetupDraft: string | null
  promptState: SetupScriptPromptState | null
}): { dismissed: boolean; handleDismiss: () => void } {
  const { activeRepo, activeWorktree, activeRepoHostIdentity, editedSetupDraft, promptState } =
    input
  const dismissedRepoIds = useAppStoreKey('setupScriptPromptDismissedRepoIds')
  const workspaceId =
    activeRepo && !isRepoOnCatalogHost(activeRepo) && activeWorktree?.repoId === activeRepo.id
      ? activeWorktree.id
      : null
  const vm = useAppStoreEntry('ephemeralVmRuntimesByWorkspaceId', workspaceId)
  const recipeSourceRepoId =
    vm && activeRepoHostIdentity && getEphemeralVmCheckoutIdentity(vm) === activeRepoHostIdentity
      ? vm.sourceRepoId
      : undefined
  const dismissed = activeRepoHostIdentity
    ? isSetupScriptPromptDismissed(
        activeRepoHostIdentity,
        dismissedRepoIds,
        // A late VM catalog read must not discard an edit already in progress.
        editedSetupDraft === null ? recipeSourceRepoId : undefined
      )
    : false

  const handleDismiss = useCallback(() => {
    if (activeRepo && activeRepoHostIdentity) {
      if (
        promptState?.repoId === activeRepo.id &&
        promptState.repoHostIdentity === activeRepoHostIdentity &&
        promptState.status === 'ok' &&
        !promptState.hasEffectiveSetup
      ) {
        track(
          'setup_script_prompt_action',
          buildSetupScriptPromptActionTelemetry({
            action: 'dismissed',
            candidate: promptState.candidate,
            hasSharedHooks: promptState.hasSharedHooks
          })
        )
      }
      appStoreActions.dismissSetupScriptPrompt(activeRepoHostIdentity, workspaceId ?? undefined)
    }
  }, [activeRepo, activeRepoHostIdentity, promptState, workspaceId])

  return { dismissed, handleDismiss }
}
