import { getRepoWorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { NotionTask } from '../../../../../shared/notion/notion-tasks'
import { getLinkedWorkItemSuggestedName } from '../../../../../shared/workspace/naming/workspace-name'
import type { Repo } from '../../../../../shared/repository/repo-types'

export function openNotionTaskComposer(
  task: Pick<NotionTask, 'title' | 'url'>,
  selectedRepos: readonly Repo[]
): void {
  appStoreActions.recordFeatureInteraction('tasks')
  // Why: the Tasks view reads a repo's own database mapping, so keep that repo selected.
  const repo = selectedRepos.length === 1 ? selectedRepos[0] : undefined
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
