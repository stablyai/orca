import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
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

/** `repo` is the row picked on; a same-id twin must never receive its choice. */
type PolicyPick = { repo: Repo; policy: SetupAgentStartupPolicy; unsaved?: boolean }
type Save = { policy: SetupAgentStartupPolicy; promise: Promise<boolean> }

function findRepoRow(rowKey: string): Repo | undefined {
  return useAppStore.getState().repos.find((repo) => getRepoRowIdentity(repo) === rowKey)
}

/** Whether the agent waits for the repo's setup script: the pick shown now, and saving it to the repo. */
export function useSetupAgentStartupPolicy(selectedRepo: Repo | undefined) {
  const savedPolicy = getRepoSetupAgentStartupPolicy(selectedRepo)
  const [policy, setPolicy] = useState(savedPolicy)
  const rowKey = selectedRepo ? getRepoRowIdentity(selectedRepo) : ''
  // Per project row: the latest pick until it is saved, and the one save running.
  const picksRef = useRef(new Map<string, PolicyPick>())
  const savesRef = useRef(new Map<string, Save>())

  // A pick whose save ended without success lasts only while its project stays selected.
  useEffect(() => {
    if (picksRef.current.get(rowKey)?.unsaved) {
      picksRef.current.delete(rowKey)
    }
  }, [rowKey])

  // Depend on the saved value; refetched repo identities must not replay stale toggles.
  useEffect(() => {
    const pick = picksRef.current.get(rowKey)
    if (pick?.unsaved && pick.policy === savedPolicy) {
      picksRef.current.delete(rowKey)
    }
    setPolicy(pick?.policy ?? savedPolicy)
  }, [rowKey, savedPolicy])

  /** Saves the given pick unless a newer one replaced it. Create passes none and saves the pick it finds. */
  const savePolicy = useCallback(
    async (pick?: PolicyPick): Promise<boolean> => {
      const picks = picksRef.current
      const saves = savesRef.current
      const wanted = pick ?? picks.get(rowKey)
      while (true) {
        if (!wanted || (pick && picks.get(rowKey) !== pick)) {
          return true
        }
        const repo = findRepoRow(rowKey)
        // Not for folders: a save replaces all hook settings, so it could undo a script saved elsewhere.
        if (!repo || !isGitRepoKind(repo)) {
          wanted.unsaved = true
          return true
        }
        let save = saves.get(rowKey)
        if (!save && getRepoSetupAgentStartupPolicy(repo) !== wanted.policy) {
          const hookSettings = buildSetupAgentStartupHookSettings(repo.hookSettings, wanted.policy)
          const promise = appStoreActions
            .updateRepo(
              repo.id,
              { hookSettings },
              { hostId: getRepoExecutionHostId(repo), expectedRepo: wanted.repo }
            )
            .finally(() => saves.delete(rowKey))
          save = { policy: wanted.policy, promise }
          saves.set(rowKey, save)
        }
        const saved = save ? await save.promise : true
        if (save && save.policy !== wanted.policy) {
          continue
        }
        wanted.unsaved = !saved
        if (saved && picks.get(rowKey) === wanted) {
          picks.delete(rowKey)
        }
        return saved
      }
    },
    [rowKey]
  )

  const changePolicy = useCallback(
    (next: SetupAgentStartupPolicy) => {
      setPolicy(next)
      const repo = findRepoRow(rowKey)
      if (!repo) {
        return
      }
      const pick = { repo, policy: next }
      picksRef.current.set(rowKey, pick)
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
    [rowKey, savePolicy]
  )

  return { policy, changePolicy, savePolicy }
}
