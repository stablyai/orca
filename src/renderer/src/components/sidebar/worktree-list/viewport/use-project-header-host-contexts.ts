import { useMemo } from 'react'
import { shallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { persistedUIValuesEqual } from '../../../../../../shared/collections/persisted-ui-equality'
import { getProjectHeaderHostContexts } from '../rows/project-header-host-context'

const hostFields = [
  'runtimeEnvironments',
  'sshConnectionStates',
  'ephemeralVmWorkspaceNames'
] as const
type HostInputs = Pick<AppState, (typeof hostFields)[number]>
type ContextArgs = Omit<Parameters<typeof getProjectHeaderHostContexts>[0], keyof HostInputs>

function createProjectHeaderHostContextsSelector(args: ContextArgs) {
  let inputs: readonly unknown[] = []
  let result: ReturnType<typeof getProjectHeaderHostContexts> = new Map()
  return (state: HostInputs) => {
    const nextInputs = [
      state.runtimeEnvironments,
      state.sshConnectionStates,
      state.ephemeralVmWorkspaceNames
    ]
    if (shallow(inputs, nextInputs)) {
      return result
    }
    inputs = nextInputs
    const next = getProjectHeaderHostContexts({
      ...args,
      runtimeEnvironments: state.runtimeEnvironments,
      sshConnectionStates: state.sshConnectionStates,
      ephemeralVmWorkspaceNames: state.ephemeralVmWorkspaceNames
    })
    if (!persistedUIValuesEqual([...result], [...next])) {
      result = next
    }
    return result
  }
}

export function useProjectHeaderHostContexts(args: ContextArgs) {
  const { rows, visibleProjectRepoIdsBySection, hosts, repoMap, projectGrouping } = args
  const select = useMemo(
    () =>
      createProjectHeaderHostContextsSelector({
        rows,
        visibleProjectRepoIdsBySection,
        hosts,
        repoMap,
        projectGrouping
      }),
    [rows, visibleProjectRepoIdsBySection, hosts, repoMap, projectGrouping]
  )
  return useAppStoreFields(hostFields, select)
}
