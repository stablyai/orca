import { useMemo } from 'react'
import { shallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { persistedUIValuesEqual } from '../../../../../../shared/collections/persisted-ui-equality'
import {
  getProjectHeaderHostContexts,
  getProjectHeaderHostSummaries,
  type ProjectHeaderHostContext,
  type ProjectHeaderHostSummary
} from '../rows/project-header-host-context'

type ContextArgs = Omit<
  Parameters<typeof getProjectHeaderHostContexts>[0],
  'runtimeEnvironments' | 'sshConnectionStates'
>

type ProjectHeaderHostViews = {
  contexts: ReadonlyMap<string, ProjectHeaderHostContext>
  summaries: ReadonlyMap<string, ProjectHeaderHostSummary>
}

function createProjectHeaderHostViewsSelector(args: ContextArgs) {
  let inputs: readonly unknown[] = []
  let result: ProjectHeaderHostViews = { contexts: new Map(), summaries: new Map() }
  return (state: AppState): ProjectHeaderHostViews => {
    const nextInputs = [state.runtimeEnvironments, state.sshConnectionStates]
    if (shallow(inputs, nextInputs)) {
      return result
    }
    inputs = nextInputs
    const next: ProjectHeaderHostViews = {
      contexts: getProjectHeaderHostContexts({
        ...args,
        runtimeEnvironments: state.runtimeEnvironments,
        sshConnectionStates: state.sshConnectionStates
      }),
      summaries: getProjectHeaderHostSummaries({
        rows: args.rows,
        hosts: args.hosts,
        runtimeEnvironments: state.runtimeEnvironments,
        sshConnectionStates: state.sshConnectionStates
      })
    }
    if (
      !persistedUIValuesEqual([...result.contexts], [...next.contexts]) ||
      !persistedUIValuesEqual([...result.summaries], [...next.summaries])
    ) {
      result = next
    }
    return result
  }
}

export function useProjectHeaderHostViews(args: ContextArgs) {
  const { rows, visibleProjectRepoIdsBySection, hosts, repoMap, projectGrouping } = args
  const select = useMemo(
    () =>
      createProjectHeaderHostViewsSelector({
        rows,
        visibleProjectRepoIdsBySection,
        hosts,
        repoMap,
        projectGrouping
      }),
    [rows, visibleProjectRepoIdsBySection, hosts, repoMap, projectGrouping]
  )
  return useAppStore(select)
}
