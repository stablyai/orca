import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import {
  buildSetupAgentStartupHookSettings,
  getRepoSetupAgentStartupPolicy
} from '#shared/workspace-setup/repo-hook-settings-defaults'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'

type PolicyPick = { policy: SetupAgentStartupPolicy }
type Save = PolicyPick & { promise: Promise<boolean> }

/** Whether the agent waits for the repo's setup script: the pick shown now, and saving it to the repo. */
export function useSetupAgentStartupPolicy(selectedRepo: Repo | undefined) {
  const savedPolicy = getRepoSetupAgentStartupPolicy(selectedRepo)
  const [policy, setPolicy] = useState(savedPolicy)
  const repoId = selectedRepo?.id
  const hostId = selectedRepo ? getRepoExecutionHostId(selectedRepo) : undefined
  const repoKey = repoId && hostId ? getRepoHostIdentityForParts(repoId, hostId) : null
  // Per project and host: the latest pick until it is saved, and the one save running.
  const picksRef = useRef(new Map<string, PolicyPick>())
  const savesRef = useRef(new Map<string, Save>())

  // Depend on the saved value; refetched repo identities must not replay stale toggles.
  useEffect(() => {
    const unsavedPick = repoKey ? picksRef.current.get(repoKey) : undefined
    setPolicy(unsavedPick?.policy ?? savedPolicy)
  }, [repoKey, savedPolicy])

  /** Saves the given pick unless a newer one replaced it; without one, saves the latest. */
  const savePolicy = useCallback(
    async (pick?: PolicyPick): Promise<boolean> => {
      if (!repoId || !hostId || !repoKey) {
        return true
      }
      const picks = picksRef.current
      const saves = savesRef.current
      while (true) {
        const wanted = picks.get(repoKey)
        const repo = useAppStore
          .getState()
          .repos.find((row) => repoMatchesHostIdentity(row, repoId, hostId))
        if (!wanted || !repo || (pick && pick !== wanted)) {
          return true
        }
        let save = saves.get(repoKey)
        if (!save && getRepoSetupAgentStartupPolicy(repo) === wanted.policy) {
          picks.delete(repoKey)
          return true
        }
        if (!save) {
          const hookSettings = buildSetupAgentStartupHookSettings(repo.hookSettings, wanted.policy)
          const promise = appStoreActions
            .updateRepo(repoId, { hookSettings }, { hostId, expectedRepo: repo })
            .finally(() => saves.delete(repoKey))
          save = { policy: wanted.policy, promise }
          saves.set(repoKey, save)
        }
        const saved = await save.promise
        if (save.policy !== wanted.policy) {
          continue
        }
        if (saved && picks.get(repoKey) === wanted) {
          picks.delete(repoKey)
        }
        return saved
      }
    },
    [hostId, repoId, repoKey]
  )

  const changePolicy = useCallback(
    (next: SetupAgentStartupPolicy) => {
      const pick = { policy: next }
      if (repoKey) {
        picksRef.current.set(repoKey, pick)
      }
      setPolicy(next)
      void savePolicy(pick).then((saved) => {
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
    [repoKey, savePolicy]
  )

  return { policy, changePolicy, savePolicy }
}
