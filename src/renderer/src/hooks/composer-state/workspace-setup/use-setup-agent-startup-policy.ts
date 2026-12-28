import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Repo } from '#shared/repository/repo-types'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import {
  buildSetupAgentStartupHookSettings,
  getRepoSetupAgentStartupPolicy
} from '#shared/workspace-setup/repo-hook-settings-defaults'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'

type RepoPolicy = { repoId: string; policy: SetupAgentStartupPolicy }

/** Whether the agent waits for the repo's setup script: the pick shown now, and saving it to the repo. */
export function useSetupAgentStartupPolicy({
  repoId,
  selectedRepo
}: {
  repoId: string
  selectedRepo: Repo | undefined
}) {
  const savedPolicy = getRepoSetupAgentStartupPolicy(selectedRepo)
  const rowKey = selectedRepo ? getRepoRowIdentity(selectedRepo) : repoId
  const [policy, setPolicy] = useState(savedPolicy)
  const policyRef = useRef(policy)
  const pendingSaveRef = useRef<(RepoPolicy & { promise: Promise<boolean> }) | null>(null)
  const unsavedPickRef = useRef<{ rowKey: string; policy: SetupAgentStartupPolicy } | null>(null)
  const latestPicksRef = useRef(new Map<string, SetupAgentStartupPolicy>())
  // Per project, so a slow Create cannot save another project's value after a switch.
  const picksToSaveRef = useRef(new Map<string, SetupAgentStartupPolicy>())

  useEffect(() => {
    policyRef.current = policy
  }, [policy])

  // Depend on the saved value; refetched repo identities must not replay stale toggles.
  useEffect(() => {
    const unsavedPick = unsavedPickRef.current
    if (unsavedPick?.rowKey === rowKey && unsavedPick.policy !== savedPolicy) {
      return
    }
    policyRef.current = savedPolicy
    setPolicy(savedPolicy)
  }, [rowKey, savedPolicy])

  // Runs last: a pick the switch no longer shows must not be saved.
  useEffect(() => {
    if (picksToSaveRef.current.get(rowKey) !== policyRef.current) {
      picksToSaveRef.current.delete(rowKey)
    }
  })

  const savePolicy = useCallback(
    async (pick?: SetupAgentStartupPolicy): Promise<boolean> => {
      const next = pick ?? picksToSaveRef.current.get(rowKey)
      const forgetUnsavedPick = (): void => {
        const unsavedPick = unsavedPickRef.current
        if (unsavedPick?.rowKey === rowKey && unsavedPick.policy === next) {
          unsavedPickRef.current = null
        }
        if (picksToSaveRef.current.get(rowKey) === next) {
          picksToSaveRef.current.delete(rowKey)
        }
      }
      while (true) {
        const currentRepo = useAppStore.getState().repos.find((repo) => repo.id === repoId)
        if (!currentRepo || !isGitRepoKind(currentRepo)) {
          return true
        }
        const pendingSave = pendingSaveRef.current
        if (pendingSave?.repoId === repoId) {
          const saved = await pendingSave.promise
          if (pendingSave.policy !== next) {
            continue
          }
          if (saved) {
            forgetUnsavedPick()
          }
          return saved
        }
        if (getRepoSetupAgentStartupPolicy(currentRepo) === next) {
          forgetUnsavedPick()
          return true
        }
        // A newer pick for this project, made while this one waited, has its own save.
        if (!next || latestPicksRef.current.get(rowKey) !== next) {
          return true
        }
        const promise = appStoreActions
          .updateRepo(repoId, {
            hookSettings: buildSetupAgentStartupHookSettings(currentRepo.hookSettings, next)
          })
          .finally(() => {
            if (pendingSaveRef.current?.promise === promise) {
              pendingSaveRef.current = null
            }
          })
        pendingSaveRef.current = { repoId, policy: next, promise }
        const saved = await promise
        if (saved) {
          forgetUnsavedPick()
        }
        return saved
      }
    },
    [repoId, rowKey]
  )

  const changePolicy = useCallback(
    (next: SetupAgentStartupPolicy) => {
      policyRef.current = next
      if (repoId) {
        unsavedPickRef.current = { rowKey, policy: next }
      }
      latestPicksRef.current.set(rowKey, next)
      picksToSaveRef.current.set(rowKey, next)
      setPolicy(next)
      void savePolicy(next).then((saved) => {
        if (!saved) {
          toast.error(
            translate(
              'auto.hooks.useComposerState.setupAgentStartupPolicySaveFailed',
              'Failed to save setup startup behavior.'
            )
          )
        }
      })
    },
    [repoId, rowKey, savePolicy]
  )

  return { policy, changePolicy, savePolicy }
}
