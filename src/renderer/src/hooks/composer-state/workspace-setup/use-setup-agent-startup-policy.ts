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
  const shownPoliciesRef = useRef(new Map([[rowKey, policy]]))
  const pendingSaveRef = useRef<(RepoPolicy & { promise: Promise<boolean> }) | null>(null)
  const unsavedPickRef = useRef<RepoPolicy | null>(null)
  const latestPicksRef = useRef(new Map<string, SetupAgentStartupPolicy>())

  // Depend on the saved value; refetched repo identities must not replay stale toggles.
  useEffect(() => {
    const unsavedPick = unsavedPickRef.current
    const shown = unsavedPick?.repoId === repoId ? unsavedPick.policy : savedPolicy
    shownPoliciesRef.current.set(rowKey, shown)
    setPolicy(shown)
  }, [repoId, rowKey, savedPolicy])

  const savePolicy = useCallback(
    async (pick?: SetupAgentStartupPolicy): Promise<boolean> => {
      // A slow Create saves after the user may have switched project: read its own project's value.
      const next = pick ?? shownPoliciesRef.current.get(rowKey)
      if (!next) {
        return true
      }
      const forgetUnsavedPick = (): void => {
        const unsavedPick = unsavedPickRef.current
        if (unsavedPick?.repoId === repoId && unsavedPick.policy === next) {
          unsavedPickRef.current = null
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
        if (latestPicksRef.current.get(rowKey) !== next) {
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
      shownPoliciesRef.current.set(rowKey, next)
      if (repoId) {
        unsavedPickRef.current = { repoId, policy: next }
      }
      latestPicksRef.current.set(rowKey, next)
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
