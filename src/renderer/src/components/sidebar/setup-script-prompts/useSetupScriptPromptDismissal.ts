import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { selectEphemeralVmWorkspaceRuntime } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import { isSetupScriptPromptDismissed } from '@/runtime/repo-hooks/setup-script-prompt'
import {
  getRepoExecutionHostId,
  isRuntimeOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts,
  type RepoHostTarget
} from '../../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'

type SetupScriptPromptDismissal = { dismissalRepoHostIdentity: string; isDismissed: boolean }

/**
 * Each recipe VM checkout is a new repo id on a new runtime host, so it is keyed by the recipe's
 * source repo, which is always local (recipes reject SSH and folder repos).
 */
export function resolveSetupScriptPromptDismissal(
  repo: RepoHostTarget,
  recipeSourceRepoId: string | undefined,
  dismissedEntries: readonly string[]
): SetupScriptPromptDismissal {
  const repoHostIdentity = getRepoHostIdentity(repo)
  if (!recipeSourceRepoId) {
    return {
      dismissalRepoHostIdentity: repoHostIdentity,
      isDismissed: isSetupScriptPromptDismissed(repoHostIdentity, dismissedEntries)
    }
  }
  const sourceHostIdentity = getRepoHostIdentityForParts(
    recipeSourceRepoId,
    LOCAL_EXECUTION_HOST_ID
  )
  return {
    dismissalRepoHostIdentity: sourceHostIdentity,
    isDismissed:
      isSetupScriptPromptDismissed(sourceHostIdentity, dismissedEntries) ||
      isSetupScriptPromptDismissed(repoHostIdentity, dismissedEntries)
  }
}

export function useSetupScriptPromptDismissal(input: {
  activeRepo: Repo | null
  activeWorktreeId: string | null
  activeWorktree: Pick<Worktree, 'repoId'> | null
}): SetupScriptPromptDismissal | null {
  const { activeRepo, activeWorktreeId, activeWorktree } = input
  const dismissedEntries = useAppStore((s) => s.setupScriptPromptDismissedRepoIds)
  const host = activeRepo && parseExecutionHostId(getRepoExecutionHostId(activeRepo))
  const mayBeRecipe =
    host?.kind === 'runtime' || (host?.kind === 'ssh' && isRuntimeOwnedSshTargetId(host.targetId))
  const hasRuntimeCatalog = typeof globalThis.window?.api?.ephemeralVm?.listRuntimes === 'function'
  const needsCatalog = mayBeRecipe && hasRuntimeCatalog
  const retryCatalog = useAppStore((s) => needsCatalog && s.ephemeralVmCatalogStatus === 'failed')
  // Retry once on first failure, then only on workspace changes or refocus.
  useEffect(() => {
    if (!retryCatalog) {
      return
    }
    const refresh = (): void => {
      void appStoreActions.refreshEphemeralVmRuntimes().catch(() => undefined)
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [retryCatalog, activeWorktreeId, activeRepo?.id])

  const recipeSourceRepoId = useAppStore((state) => {
    // Never persist a disposable checkout key while its source is still unknown.
    if (
      needsCatalog &&
      (state.ephemeralVmCatalogStatus !== 'loaded' || (activeWorktreeId && !activeWorktree))
    ) {
      return null
    }
    if (!activeWorktreeId || !activeRepo || activeWorktree?.repoId !== activeRepo.id) {
      return undefined
    }
    const runtime = selectEphemeralVmWorkspaceRuntime(state, activeWorktreeId)
    return runtime ? (runtime.sourceRepoId ?? null) : undefined
  })
  return activeRepo && recipeSourceRepoId !== null
    ? resolveSetupScriptPromptDismissal(activeRepo, recipeSourceRepoId, dismissedEntries)
    : null
}
