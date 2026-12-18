import { useEffect, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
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
  const previousIsDismissedRef = useRef(isDismissed)
  // Remember activation signals while inspection clears prompt state, then replay them once eligible.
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
    previousWorktreeIdRef.current = activeWorktreeId
    previousRepoHostIdentityRef.current = activeRepoHostIdentity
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
    if (hostChanged || isDismissed || unsuppressed) {
      // Inspection handles repo changes, unsuppression and reconnects (via the cache fingerprint).
      pendingRevalidationRef.current = false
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
    requestRevalidation,
    sidebarOpen
  ])
}
