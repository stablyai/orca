import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { HookCheckResult } from '#shared/rpc-contract/repo-rpc-results'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { ComposerSetupInspection } from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import { checkRuntimeHooks } from '@/runtime/repo-hooks/runtime-hooks-client'

/** Reads a repo's orca.yaml hooks, and keeps the last ones with the host and repo they belong to. */
export function useSetupHookCheck({
  selectedRepoExecutionHostId,
  selectedRepoHookContextKey
}: {
  selectedRepoExecutionHostId: ExecutionHostId | null
  selectedRepoHookContextKey: string | null
}) {
  const [yamlHooks, setYamlHooks] = useState<OrcaHooks | null>(null)
  const [checkedHooksContextKey, setCheckedHooksContextKey] = useState<string | null>(null)
  const [hookCheckFailed, setHookCheckFailed] = useState(false)

  const selectedContextKeyRef = useRef(selectedRepoHookContextKey)
  useEffect(() => {
    selectedContextKeyRef.current = selectedRepoHookContextKey
  }, [selectedRepoHookContextKey])

  const hookCheckRef = useRef<{
    key: string
    promise: Promise<HookCheckResult>
  } | null>(null)

  const loadHookCheckForRepo = useCallback(
    (targetRepoId: string, options?: { background?: boolean }): Promise<HookCheckResult> => {
      const background = options?.background === true
      // A submit must not reuse the open-time check's stopped-distro refusal.
      const key = JSON.stringify([
        selectedRepoExecutionHostId ?? 'local',
        targetRepoId,
        ...(background ? ['background'] : [])
      ])
      const existing = hookCheckRef.current
      if (existing?.key === key) {
        return existing.promise
      }
      // Evict rejected checks so transient errors can retry; inspect only the repo’s known host.
      const promise: Promise<HookCheckResult> = (
        selectedRepoExecutionHostId
          ? checkRuntimeHooks(selectedRepoExecutionHostId, targetRepoId, { background })
          : Promise.reject(new Error('The project host is unknown.'))
      ).catch((error: unknown) => {
        if (hookCheckRef.current?.promise === promise) {
          hookCheckRef.current = null
        }
        throw error
      })
      hookCheckRef.current = { key, promise }
      return promise
    },
    [selectedRepoExecutionHostId]
  )

  const commitHookCheckIfCurrent = useCallback(
    (targetContextKey: string, { hooks, failed }: ComposerSetupInspection): void => {
      // A running Create can finish its check after the user switched project.
      if (selectedContextKeyRef.current !== targetContextKey) {
        return
      }
      setYamlHooks(hooks)
      setHookCheckFailed(failed)
      setCheckedHooksContextKey(targetContextKey)
    },
    []
  )

  return {
    yamlHooks,
    checkedHooksContextKey,
    hookCheckFailed,
    loadHookCheckForRepo,
    commitHookCheckIfCurrent
  }
}
