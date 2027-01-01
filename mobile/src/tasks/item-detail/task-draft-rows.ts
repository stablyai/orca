import { durableDraftRowKey } from '../../drafts/durable-draft-rows'
import { useDurableDraftField } from '../../drafts/durable-draft-fields'
import { taskItemIdentity } from './github-task-identity'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'

// Tasks rows are host-scoped (`''` worktree part); the shell binds the host.
function taskCommentDraftKey(id: string): string {
  return durableDraftRowKey('taskComment', '', id)
}

const TASK_CREATE_DRAFT_KEY = durableDraftRowKey('taskCreate', '', '')

/** The open item's comment box, kept per item. */
export function useTaskCommentDraft(item: ActionableTaskItem | null) {
  return useDurableDraftField(item && taskCommentDraftKey(taskItemIdentity(item)), 'text')
}

/** The New issue sheet's title and body and the repository they are for, kept until a create succeeds and read only
 *  once the sheet opens. */
export function useTaskCreateDraft(open: boolean) {
  const key = open ? TASK_CREATE_DRAFT_KEY : null
  const [createTitle, setCreateTitle] = useDurableDraftField(key, 'title')
  const [createBody, setCreateBody] = useDurableDraftField(key, 'body')
  const [repoId, setCreateDraftRepoId] = useDurableDraftField(key, 'repo')
  return {
    createTitle,
    setCreateTitle,
    createBody,
    setCreateBody,
    // Left over from an issue that was created, it says nothing about the next one.
    createDraftRepoId: createTitle || createBody ? repoId : '',
    setCreateDraftRepoId
  }
}
