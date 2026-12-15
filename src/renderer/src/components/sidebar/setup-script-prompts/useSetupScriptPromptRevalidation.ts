import { useEffect, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { MAX_SETUP_PROMPT_INSPECTION_CACHE_ENTRIES } from './setup-script-prompt-inspection-cache'
import type { SetupScriptPromptState } from './setup-script-prompt-render-state'

/** Revisiting an already-activated worktree re-inspects at most this often. */
export const SETUP_PROMPT_REVISIT_REVALIDATION_INTERVAL_MS = 30_000

/** Reinspect external setup changes so stale setup prompts can clear without reopening the sidebar. */
export function useSetupScriptPromptRevalidation(input: {
  activeRepo: Repo | null
  isDismissed: boolean
  sidebarOpen: boolean
  promptState: SetupScriptPromptState | null
  requestRevalidation: () => void
}): void {
  const { activeRepo, isDismissed, sidebarOpen, promptState, requestRevalidation } = input
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeRepoHostIdentity = activeRepo ? getRepoHostIdentity(activeRepo) : null
  const repoHost = parseExecutionHostId(activeRepo ? getRepoExecutionHostId(activeRepo) : null)
  const repoRuntimeEnvironmentId = repoHost?.kind === 'runtime' ? repoHost.environmentId : null
  // Subscribe to the repo’s owning runtime so unrelated reconnects do not trigger inspections.
  const repoConnectionGeneration = useRuntimeHostStatusSelector(
    repoRuntimeEnvironmentId,
    (entry) => entry?.connectionGeneration ?? 0
  )

  // Revalidate stale negative/failed results; forbidden or already-effective setup needs no extra RPC.
  const promptBelongsToActiveRepo =
    promptState?.repoId === activeRepo?.id &&
    Boolean(activeRepo && promptState?.repoHostIdentity === activeRepoHostIdentity)
  const promptNeedsRevalidation =
    promptBelongsToActiveRepo &&
    (promptState?.status === 'error' ||
      promptState?.status === 'distro-stopped' ||
      (promptState?.status === 'ok' && !promptState.hasEffectiveSetup))

  // Focus may reveal disk or terminal changes that React inputs cannot observe.
  useEffect(() => {
    if (
      !sidebarOpen ||
      !activeRepo ||
      !isGitRepoKind(activeRepo) ||
      isDismissed ||
      !promptNeedsRevalidation
    ) {
      return
    }
    window.addEventListener('focus', requestRevalidation)
    return () => {
      window.removeEventListener('focus', requestRevalidation)
    }
  }, [activeRepo, isDismissed, requestRevalidation, promptNeedsRevalidation, sidebarOpen])

  // Creation hooks may settle on first activation; initial inspection already covers mount/remount.
  const previousWorktreeIdRef = useRef(activeWorktreeId)
  const previousRepoHostIdentityRef = useRef(activeRepoHostIdentity)
  const previousConnectionGenerationRef = useRef(repoConnectionGeneration)
  const previousIsDismissedRef = useRef(isDismissed)
  // Remember activation/reconnect signals while inspection clears prompt state, then replay them once eligible.
  const pendingRevalidationRef = useRef(false)
  // Track first activation and throttle revisits to avoid two remote calls per workspace click.
  const activatedWorktreeIdsRef = useRef(
    new Set<string>(activeWorktreeId ? [activeWorktreeId] : [])
  )
  const lastActivationRevalidationAtRef = useRef(Number.NEGATIVE_INFINITY)

  useEffect(() => {
    const worktreeChanged = previousWorktreeIdRef.current !== activeWorktreeId
    const hostChanged = previousRepoHostIdentityRef.current !== activeRepoHostIdentity
    const unsuppressed = previousIsDismissedRef.current && !isDismissed
    // Reconnect can make an unreadable setup file readable without changing any other prompt input.
    const reconnected = repoConnectionGeneration > previousConnectionGenerationRef.current
    previousWorktreeIdRef.current = activeWorktreeId
    previousRepoHostIdentityRef.current = activeRepoHostIdentity
    previousConnectionGenerationRef.current = repoConnectionGeneration
    previousIsDismissedRef.current = isDismissed
    const activated = activatedWorktreeIdsRef.current
    const firstActivation = activeWorktreeId !== null && !activated.has(activeWorktreeId)
    if (
      !isDismissed &&
      activeWorktreeId !== null &&
      (worktreeChanged || hostChanged || unsuppressed)
    ) {
      activated.delete(activeWorktreeId)
      activated.add(activeWorktreeId)
      if (activated.size > MAX_SETUP_PROMPT_INSPECTION_CACHE_ENTRIES) {
        const oldest = activated.values().next().value
        if (oldest !== undefined) {
          activated.delete(oldest)
        }
      }
    }
    if (hostChanged || isDismissed) {
      // A repo/host switch runs the card's own inspection, so no extra pass is owed.
      pendingRevalidationRef.current = false
    } else if (unsuppressed) {
      // Unsuppression may serve a cached result, so a newly activated worktree still owes a fresh read.
      pendingRevalidationRef.current = worktreeChanged && firstActivation
    } else if (reconnected) {
      pendingRevalidationRef.current = true
    } else if (worktreeChanged) {
      if (
        firstActivation ||
        Date.now() - lastActivationRevalidationAtRef.current >=
          SETUP_PROMPT_REVISIT_REVALIDATION_INTERVAL_MS
      ) {
        pendingRevalidationRef.current = true
      }
    }

    if (
      !pendingRevalidationRef.current ||
      !sidebarOpen ||
      !activeRepo ||
      !isGitRepoKind(activeRepo) ||
      isDismissed ||
      !promptNeedsRevalidation
    ) {
      return
    }
    pendingRevalidationRef.current = false
    lastActivationRevalidationAtRef.current = Date.now()
    requestRevalidation()
  }, [
    activeRepo,
    activeRepoHostIdentity,
    activeWorktreeId,
    isDismissed,
    promptNeedsRevalidation,
    repoConnectionGeneration,
    requestRevalidation,
    sidebarOpen
  ])
}
