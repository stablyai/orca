import { useTaskPageStoreBindings } from './use-task-page-store-bindings'
import { useTaskPageRepoSelection } from './use-task-page-repo-selection'
import { useTaskPageRuntimeHosts } from './use-task-page-runtime-hosts'
import { useTaskPageSourceAvailability } from './use-task-page-source-availability'
import { useTaskPageSourceSummary } from './use-task-page-source-summary'
import { useTaskPageProviderState } from './use-task-page-provider-state'

/** Settings, projects, accounts and the chosen provider: the groups most later hooks read. */
export function useTaskPageSourceGroups() {
  const { taskPage, repoCatalog, providerStatus } = useTaskPageStoreBindings()
  const { repoScope, accountScope, listOptions } = useTaskPageRepoSelection({
    taskPage,
    repoCatalog,
    providerStatus
  })
  const { sourceState, taskHosts } = useTaskPageRuntimeHosts({
    taskPage,
    repoCatalog,
    repoScope,
    listOptions
  })
  const sourceHosts = useTaskPageSourceAvailability({
    taskPage,
    repoCatalog,
    providerStatus,
    repoScope,
    accountScope,
    sourceState,
    taskHosts
  })
  const availabilityNotices = useTaskPageSourceSummary({
    taskPage,
    providerStatus,
    repoScope,
    listOptions,
    sourceState,
    taskHosts,
    sourceHosts
  })
  const { resumeState, githubModeState, gitlabFetch, gitlabTodoList, gitlabPage } =
    useTaskPageProviderState({ taskPage, repoScope, listOptions, sourceState })
  return {
    gitlabFetch,
    source: {
      taskPage,
      repoCatalog,
      providerStatus,
      repoScope,
      accountScope,
      listOptions,
      sourceState,
      taskHosts,
      sourceHosts,
      availabilityNotices,
      resumeState,
      githubModeState,
      gitlabPage,
      gitlabTodoList
    }
  }
}
