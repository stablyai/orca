import type { Project } from '#shared/project/project-types'
import type { LocalTask } from '#shared/work-items/local-task'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { normalizeTaskSourceContext } from '#shared/work-items/task-source-context'
import { getLinkedWorkItemSuggestedName } from '#shared/workspace/naming/workspace-name'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { getRepoWorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { useAppStore } from '@/store'

/** Opens the workspace composer on the task's own project, with the task linked. */
export function openLocalTaskWorkspaceComposer(task: LocalTask, project: Project): void {
  const { activeRepoId, openModal, projectHostSetups, recordFeatureInteraction, repos } =
    useAppStore.getState()
  recordFeatureInteraction('local-tasks')
  const projectRepos = repos.filter((repo) => project.sourceRepoIds.includes(repo.id))
  const repo = projectRepos.find(({ id }) => id === activeRepoId) ?? projectRepos[0]
  const linkedWorkItem: LinkedWorkItemSummary = {
    type: 'issue',
    provider: 'local',
    number: task.id,
    title: task.title,
    url: task.url,
    linkedContext: {
      provider: 'local',
      version: 1,
      renderedText: [task.title, task.description].filter(Boolean).join('\n\n')
    }
  }
  openModal('new-workspace-composer', {
    linkedWorkItem,
    taskSourceContext: normalizeTaskSourceContext({
      provider: 'local',
      projectId: project.id,
      hostId: LOCAL_EXECUTION_HOST_ID
    }),
    ...(repo
      ? {
          initialRepoId: repo.id,
          initialWorkspaceTarget: getRepoWorkspaceCreationTargetHint(repo, projectHostSetups)
        }
      : // Names the project so the composer cannot fall back to another project's repo.
        { initialWorkspaceTarget: { projectId: project.id, hostId: LOCAL_EXECUTION_HOST_ID } }),
    prefilledName: getLinkedWorkItemSuggestedName(task),
    telemetrySource: 'sidebar'
  })
}
