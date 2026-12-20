import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { inspectSetupScriptPromptState } from '@/runtime/repo-hooks/setup-script-prompt'
import {
  checkRuntimeHooks,
  inspectRuntimeSetupScriptImports
} from '@/runtime/repo-hooks/runtime-hooks-client'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type {
  SetupScriptDraftEdit,
  SetupScriptPromptState
} from './setup-script-prompt-render-state'
import {
  getSetupScriptPromptRepoFingerprint,
  invalidateCachedSetupScriptPromptState,
  readCachedSetupScriptPromptState,
  syncSetupScriptPromptCacheSettings,
  writeCachedSetupScriptPromptState
} from './setup-script-prompt-inspection-cache'

/** Inspect the active repo's setup while the prompt can show; settings changes and retries inspect again. */
export function useSetupScriptPromptInspection(input: {
  activeRepo: Repo | null
  isDismissed: boolean
  waitingForWorktree: boolean
  sidebarOpen: boolean
  settings: GlobalSettings | null
  inspectionRetryKey: number
  setPromptState: (state: SetupScriptPromptState | null) => void
  setSetupDraftEdit: Dispatch<SetStateAction<SetupScriptDraftEdit | null>>
}): void {
  const {
    activeRepo,
    isDismissed,
    waitingForWorktree,
    sidebarOpen,
    settings,
    inspectionRetryKey,
    setPromptState,
    setSetupDraftEdit
  } = input
  const repoHost = parseExecutionHostId(activeRepo ? getRepoExecutionHostId(activeRepo) : null)
  const repoRuntimeEnvironmentId = repoHost?.kind === 'runtime' ? repoHost.environmentId : null
  const repoConnectionGeneration = useRuntimeHostStatusSelector(
    repoRuntimeEnvironmentId,
    (entry) => entry?.connectionGeneration ?? 0
  )
  const previousRetryKeyRef = useRef(inspectionRetryKey)

  useEffect(() => {
    const retryChanged = previousRetryKeyRef.current !== inspectionRetryKey
    previousRetryKeyRef.current = inspectionRetryKey
    const settingsChanged = syncSetupScriptPromptCacheSettings(settings)

    if (activeRepo && (waitingForWorktree || isDismissed)) {
      invalidateCachedSetupScriptPromptState(getRepoHostIdentity(activeRepo))
    }
    if (!sidebarOpen || !activeRepo || !isGitRepoKind(activeRepo)) {
      setPromptState(null)
      setSetupDraftEdit(null)
      return
    }

    const repo = activeRepo
    const repoHostIdentity = getRepoHostIdentity(repo)
    if (isDismissed || waitingForWorktree) {
      setPromptState(null)
      if (isDismissed) {
        setSetupDraftEdit((edit) => (edit?.repoHostIdentity === repoHostIdentity ? null : edit))
      }
      return
    }
    const fingerprint = getSetupScriptPromptRepoFingerprint(repo, repoConnectionGeneration)
    const forceReinspect = retryChanged || settingsChanged

    if (forceReinspect) {
      // Clear before awaiting so an interrupted revalidation cannot fall back to stale cache.
      invalidateCachedSetupScriptPromptState(repoHostIdentity)
    } else {
      const cached = readCachedSetupScriptPromptState(repoHostIdentity, fingerprint)
      if (cached) {
        setPromptState(cached)
        return
      }
    }

    const controller = new AbortController()
    setPromptState(null)

    async function inspectRepoSetup(): Promise<void> {
      const hostId = getRepoExecutionHostId(repo)
      const inspection = await inspectSetupScriptPromptState({
        repo,
        signal: controller.signal,
        checkHooks: () =>
          checkRuntimeHooks(hostId, repo.id, { background: true, signal: controller.signal }),
        inspectImports: () =>
          inspectRuntimeSetupScriptImports(hostId, repo.id, { signal: controller.signal })
      })
      if (!controller.signal.aborted && inspection) {
        const nextState: SetupScriptPromptState = {
          ...inspection,
          repoHostIdentity
        }
        writeCachedSetupScriptPromptState(repoHostIdentity, fingerprint, nextState)
        setPromptState(nextState)
      }
    }

    void inspectRepoSetup()

    return () => {
      controller.abort()
    }
  }, [
    activeRepo,
    inspectionRetryKey,
    isDismissed,
    waitingForWorktree,
    repoConnectionGeneration,
    settings,
    sidebarOpen,
    setPromptState,
    setSetupDraftEdit
  ])
}
