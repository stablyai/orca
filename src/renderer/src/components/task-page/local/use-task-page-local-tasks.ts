import { useMemo, useState } from 'react'
import type { LocalTask } from '#shared/work-items/local-task'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { TaskPageGroups } from '../task-page-groups'
import { useLocalTasks } from './use-local-tasks'

/** `task` is null for a new task; it stays set while the editor closes. */
type LocalTaskEditor = { open: boolean; task: LocalTask | null; projectId: string | null }

export function useTaskPageLocalTasks(groups: Pick<TaskPageGroups, 'taskPage' | 'sourceState'>) {
  const { preselectedRepoId } = groups.taskPage.pageData
  const projects = useAppStoreKey('projects')
  const activeRepoId = useAppStoreKey('activeRepoId')
  const [pickedProjectId, setLocalTaskProjectId] = useState<string | null>(null)
  const [localTaskEditor, setLocalTaskEditor] = useState<LocalTaskEditor>({
    open: false,
    task: null,
    projectId: null
  })

  const localTaskProjects = useMemo(
    () => [...projects].sort((left, right) => left.displayName.localeCompare(right.displayName)),
    [projects]
  )
  const projectOfRepo = (repoId: string | null | undefined) =>
    repoId ? projects.find((project) => project.sourceRepoIds.includes(repoId)) : undefined
  const editedProject = localTaskEditor.open
    ? projects.find((project) => project.id === localTaskEditor.projectId)
    : undefined
  const localTaskProject =
    editedProject ??
    projects.find((project) => project.id === pickedProjectId) ??
    projectOfRepo(preselectedRepoId) ??
    projectOfRepo(activeRepoId) ??
    localTaskProjects[0] ??
    null

  const tasks = useLocalTasks(
    groups.sourceState.taskSource === 'local' ? (localTaskProject?.id ?? null) : null
  )
  return {
    ...tasks,
    localTaskProjects,
    localTaskProject,
    setLocalTaskProjectId,
    localTaskEditor,
    /** Another project shows by then, and saving would write this task to that one. */
    localTaskEditorProjectGone: localTaskEditor.open && !editedProject,
    openLocalTaskEditor: (task: LocalTask | null) =>
      setLocalTaskEditor({ open: true, task, projectId: localTaskProject?.id ?? null }),
    closeLocalTaskEditor: () => setLocalTaskEditor((editor) => ({ ...editor, open: false }))
  }
}
