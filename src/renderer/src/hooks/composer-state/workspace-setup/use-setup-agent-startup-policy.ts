import { useCallback, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { Repo } from '#shared/repository/repo-types'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getRepoSetupAgentStartupPolicy } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { translate } from '@/i18n/i18n'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import { startupPolicyPicks as picks } from './startup-policy-picks'

/** Whether the agent waits for the repo's setup script: the pick shown now, and saving it to the repo. */
export function useSetupAgentStartupPolicy(selectedRepo: Repo | undefined) {
  const rowKey = selectedRepo ? getRepoRowIdentity(selectedRepo) : ''
  const pick = useSyncExternalStore(picks.subscribe, () => picks.get(rowKey))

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

  // Bound to this row and pick: a running Create keeps those it was pressed with.
  const savePolicy = useCallback(() => picks.settle(rowKey, pick), [rowKey, pick])

  return {
    policy: pick?.policy ?? getRepoSetupAgentStartupPolicy(selectedRepo),
    changePolicy,
    savePolicy
  }
}
