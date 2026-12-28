import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { Repo } from '#shared/repository/repo-types'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getRepoSetupAgentStartupPolicy } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { translate } from '@/i18n/i18n'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { startupPolicyPicks as picks } from './startup-policy-picks'

/** Whether the agent waits for the repo's setup script: the pick shown now, and saving it to the repo. */
export function useSetupAgentStartupPolicy(selectedRepo: Repo | undefined) {
  const rowKey = selectedRepo ? getRepoRowIdentity(selectedRepo) : ''
  const [shownRows] = useState(() => new Set<string>())
  const pickedPolicy = useSyncExternalStore(picks.subscribe, () => picks.get(rowKey))

  useEffect(() => {
    shownRows.add(rowKey)
  }, [shownRows, rowKey])
  useEffect(() => picks.hold(shownRows), [shownRows])
  useEffect(() => subscribeAppStoreKeys(['repos'], picks.dropSettled), [])

  const changePolicy = useCallback(
    (next: SetupAgentStartupPolicy) => {
      void picks.pick(rowKey, next).then((saved) => {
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
    [rowKey]
  )

  // Bound to this row: a running Create keeps it when another project is selected.
  const savePolicy = useCallback(() => picks.saveUnsaved(rowKey), [rowKey])

  const holdPick = useCallback(() => picks.hold(new Set([rowKey])), [rowKey])

  return {
    policy: pickedPolicy ?? getRepoSetupAgentStartupPolicy(selectedRepo),
    changePolicy,
    savePolicy,
    holdPick
  }
}
