import { getRepoWorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { NotionTask } from '../../../../../shared/notion/notion-tasks'
import { getLinkedWorkItemSuggestedName } from '../../../../../shared/workspace/naming/workspace-name'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export function openNotionTaskComposer(
  task: Pick<NotionTask, 'title' | 'url'>,
  selectedRepos: readonly Repo[],
  sourceHostId: ExecutionHostId
): void {
  appStoreActions.recordFeatureInteraction('tasks')
  // Why: the Tasks view reads a repo's own database mapping, so keep that repo selected.
  // Why: a task browsed on a remote host should start there, as Jira tasks do.
  const repo =
    selectedRepos.length === 1
      ? selectedRepos[0]
      : sourceHostId === LOCAL_EXECUTION_HOST_ID
        ? undefined
        : selectedRepos.find((entry) => getRepoExecutionHostId(entry) === sourceHostId)
  appStoreActions.openModal('new-workspace-composer', {
    linkedWorkItem: {
      type: 'issue',
      provider: 'notion',
      number: 0,
      title: task.title,
      url: task.url
    } satisfies LinkedWorkItemSummary,
    initialRepoId: repo?.id,
    initialWorkspaceTarget: repo
      ? getRepoWorkspaceCreationTargetHint(repo, useAppStore.getState().projectHostSetups)
      : undefined,
    prefilledName: getLinkedWorkItemSuggestedName({ title: task.title }),
    telemetrySource: 'sidebar'
  })
}
