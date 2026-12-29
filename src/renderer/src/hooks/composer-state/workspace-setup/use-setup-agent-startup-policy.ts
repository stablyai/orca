import { useCallback, useRef, useState } from 'react'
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

type RowPolicy = { policy: SetupAgentStartupPolicy; promise: Promise<boolean> }
/** A project's pick until its save ends, then only that save if it was refused. */
type RowPick = { policy?: SetupAgentStartupPolicy; refused?: Promise<boolean> }

/** Whether the agent waits for the repo's setup script: the pick shown now, and saving it to the repo. */
export function useSetupAgentStartupPolicy({
  repoId,
  selectedRepo
}: {
  repoId: string
  selectedRepo: Repo | undefined
}) {
  const rowKey = selectedRepo ? getRepoRowIdentity(selectedRepo) : repoId
  const [picks, setPicks] = useState<ReadonlyMap<string, RowPick>>(new Map())
  const picksRef = useRef(picks)
  const pendingSavesRef = useRef(new Map<string, RowPolicy>())
  const shownPick = picks.get(rowKey)

  const setPick = useCallback(
    (pick: RowPick) => {
      picksRef.current = new Map(picksRef.current).set(rowKey, pick)
      setPicks(picksRef.current)
    },
    [rowKey]
  )

  const savePolicy = useCallback(
    async (pick?: SetupAgentStartupPolicy): Promise<boolean> => {
      const current = picksRef.current.get(rowKey)
      const next = pick ?? current?.policy
      if (!next) {
        // Refused since Create was pressed: stop rather than create without the choice it was pressed with.
        return !current?.refused || current.refused === shownPick?.refused
      }
      const endPick = (refused?: Promise<boolean>): void => {
        if (picksRef.current.get(rowKey)?.policy === next) {
          setPick({ refused })
        }
      }
      while (true) {
        const currentRepo = useAppStore
          .getState()
          .repos.find((repo) => getRepoRowIdentity(repo) === rowKey)
        if (!currentRepo || !isGitRepoKind(currentRepo)) {
          return true
        }
        const pendingSave = pendingSavesRef.current.get(rowKey)
        if (pendingSave) {
          const saved = await pendingSave.promise
          if (pendingSave.policy !== next) {
            continue
          }
          endPick(saved ? undefined : pendingSave.promise)
          return saved
        }
        if (getRepoSetupAgentStartupPolicy(currentRepo) === next) {
          endPick()
          return true
        }
        // A newer pick for this project, made while this one waited, has its own save.
        if (pick && picksRef.current.get(rowKey)?.policy !== pick) {
          return true
        }
        const promise = appStoreActions
          .updateRepo(
            currentRepo.id,
            { hookSettings: buildSetupAgentStartupHookSettings(currentRepo.hookSettings, next) },
            { hostId: getRepoExecutionHostId(currentRepo), expectedRepo: currentRepo }
          )
          .finally(() => pendingSavesRef.current.delete(rowKey))
        pendingSavesRef.current.set(rowKey, { policy: next, promise })
        const saved = await promise
        endPick(saved ? undefined : promise)
        return saved
      }
    },
    [rowKey, setPick, shownPick]
  )

  const changePolicy = useCallback(
    (next: SetupAgentStartupPolicy) => {
      setPick({ policy: next })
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
    [savePolicy, setPick]
  )

  return {
    policy: shownPick?.policy ?? getRepoSetupAgentStartupPolicy(selectedRepo),
    changePolicy,
    savePolicy
  }
}
