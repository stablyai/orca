import { useEffect, useRef } from 'react'
import { inspectSetupScriptPromptState } from '@/runtime/repo-hooks/setup-script-prompt'
import {
  checkRuntimeHooks,
  inspectRuntimeSetupScriptImports
} from '@/runtime/repo-hooks/runtime-hooks-client'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  SetupScriptDraftEdit,
  SetupScriptPromptState
} from './setup-script-prompt-render-state'
import {
  clearSetupScriptPromptInspectionCache,
  getSetupScriptPromptRepoFingerprint,
  readCachedSetupScriptPromptState,
  writeCachedSetupScriptPromptState
} from './setup-script-prompt-inspection-cache'

/** Inspect the active repo's setup while the prompt can show; settings changes and retries inspect again. */
export function useSetupScriptPromptInspection(input: {
  activeRepo: Repo | null
  isDismissed: boolean
  sidebarOpen: boolean
  settings: GlobalSettings | null
  inspectionRetryKey: number
  setPromptState: (state: SetupScriptPromptState | null) => void
  setSetupDraftEdit: (edit: SetupScriptDraftEdit | null) => void
}): void {
  const {
    activeRepo,
    isDismissed,
    sidebarOpen,
    settings,
    inspectionRetryKey,
    setPromptState,
    setSetupDraftEdit
  } = input
  const previousRetryKeyRef = useRef(inspectionRetryKey)
  const previousSettingsRef = useRef(settings)

  useEffect(() => {
    const retryChanged = previousRetryKeyRef.current !== inspectionRetryKey
    const settingsChanged = previousSettingsRef.current !== settings
    previousRetryKeyRef.current = inspectionRetryKey
    previousSettingsRef.current = settings

    if (settingsChanged) {
      clearSetupScriptPromptInspectionCache()
    }

    if (!sidebarOpen || !activeRepo || !isGitRepoKind(activeRepo) || isDismissed) {
      setPromptState(null)
      setSetupDraftEdit(null)
      return
    }

    const repo = activeRepo
    const repoHostIdentity = getRepoHostIdentity(repo)
    const fingerprint = getSetupScriptPromptRepoFingerprint(repo)
    const forceReinspect = retryChanged || settingsChanged

    if (!forceReinspect) {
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
    settings,
    sidebarOpen,
    setPromptState,
    setSetupDraftEdit
  ])
}
