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

/** `rowKey` tells apart rows that share a repo ID (other host, other SSH target). */
type RepoPolicy = { repoId: string; rowKey: string; policy: SetupAgentStartupPolicy }

/** Whether the agent waits for the repo's setup script: the pick shown now, and saving it to the repo. */
export function useSetupAgentStartupPolicy({
  repoId,
  selectedRepo
}: {
  repoId: string
  selectedRepo: Repo | undefined
}) {
  const savedPolicy = getRepoSetupAgentStartupPolicy(selectedRepo)
  const rowKey = selectedRepo ? getRepoRowIdentity(selectedRepo) : ''
  const [policy, setPolicy] = useState(savedPolicy)
  const policyRef = useRef(policy)
  const pendingSaveRef = useRef<(RepoPolicy & { promise: Promise<boolean> }) | null>(null)
  const unsavedPickRef = useRef<RepoPolicy | null>(null)
  const latestPicksRef = useRef(new Map<string, SetupAgentStartupPolicy>())

  useEffect(() => {
    policyRef.current = policy
  }, [policy])

  // Depend on the saved value; refetched repo identities must not replay stale toggles.
  useEffect(() => {
    const unsavedPick = unsavedPickRef.current
    const isPickedHere = rowKey ? unsavedPick?.rowKey === rowKey : unsavedPick?.repoId === repoId
    if (unsavedPick && isPickedHere && unsavedPick.policy !== savedPolicy) {
      // Back on a project whose pick is still being saved.
      if (pendingSaveRef.current?.rowKey === rowKey) {
        policyRef.current = unsavedPick.policy
        setPolicy(unsavedPick.policy)
      }
      return
    }
    policyRef.current = savedPolicy
    setPolicy(savedPolicy)
  }, [repoId, rowKey, savedPolicy])

  const savePolicy = useCallback(
    async (pick?: SetupAgentStartupPolicy): Promise<boolean> => {
      const next = pick ?? policyRef.current
      const forgetUnsavedPick = (): void => {
        const unsavedPick = unsavedPickRef.current
        if (unsavedPick?.rowKey === rowKey && unsavedPick.policy === next) {
          unsavedPickRef.current = null
        }
      }
      while (true) {
        const currentRepo = useAppStore
          .getState()
          .repos.find((repo) => getRepoRowIdentity(repo) === rowKey)
        if (!currentRepo || !isGitRepoKind(currentRepo)) {
          return true
        }
        const pendingSave = pendingSaveRef.current
        if (pendingSave?.rowKey === rowKey) {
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
        // A newer pick made while this one waited is saved by its own call.
        if (pick && latestPicksRef.current.get(rowKey) !== pick) {
          return true
        }
        const promise = appStoreActions
          .updateRepo(
            repoId,
            { hookSettings: buildSetupAgentStartupHookSettings(currentRepo.hookSettings, next) },
            { hostId: getRepoExecutionHostId(currentRepo), expectedRepo: currentRepo }
          )
          .finally(() => {
            if (pendingSaveRef.current?.promise === promise) {
              pendingSaveRef.current = null
            }
          })
        pendingSaveRef.current = { repoId, rowKey, policy: next, promise }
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
        unsavedPickRef.current = { repoId, rowKey, policy: next }
        latestPicksRef.current.set(rowKey, next)
      }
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
