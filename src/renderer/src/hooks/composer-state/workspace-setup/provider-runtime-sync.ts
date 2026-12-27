import type { HookCheckResult } from '../../../../../shared/rpc-contract/repo-rpc-results'
import type { ComposerGroups } from '../composer-groups'
import { useEffect, useCallback, useRef } from 'react'
import type { OrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { checkRuntimeHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

export function useComposerProviderRuntimeSync(
  groups: Pick<ComposerGroups, 'runtimeTargetSelection' | 'asyncComposerState'>
) {
  const {
    repoId,
    selectedRepo,
    selectedRepoExecutionHostId,
    selectedRepoHookContextKey,
    selectedRepoIsGit,
    selectedRepoTarget
  } = groups.runtimeTargetSelection
  const { selectedRepoPath, setCheckedHooksContextKey, setSelectedRepoSlug, setYamlHooks } =
    groups.asyncComposerState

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
    (targetContextKey: string, hooks: OrcaHooks | null): boolean => {
      if (selectedRepoHookContextKey !== targetContextKey) {
        return false
      }
      setYamlHooks(hooks)
      setCheckedHooksContextKey(targetContextKey)
      return true
    },
    [selectedRepoHookContextKey, setCheckedHooksContextKey, setYamlHooks]
  )

  useEffect(() => {
    if (!selectedRepo || !selectedRepoPath || !selectedRepoIsGit) {
      setSelectedRepoSlug(null)
      return
    }
    let cancelled = false
    const target = selectedRepoTarget
    if (!target) {
      setSelectedRepoSlug(null)
      return
    }
    const slugRequest =
      target.kind === 'environment'
        ? callRuntimeRpc(target, 'github.repoSlug', { repo: repoId }, { timeoutMs: 30_000 })
        : // Opening the composer is not a user act on the repo's WSL distro.
          window.api.gh.repoSlug({ repoPath: selectedRepoPath, repoId })
    void slugRequest
      .then((result) => {
        if (cancelled) {
          return
        }
        setSelectedRepoSlug(result)
      })
      .catch(() => {
        if (!cancelled) {
          setSelectedRepoSlug(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    repoId,
    selectedRepo,
    selectedRepoIsGit,
    selectedRepoPath,
    selectedRepoTarget,
    setSelectedRepoSlug
  ])

  return {
    loadHookCheckForRepo,
    commitHookCheckIfCurrent
  }
}
