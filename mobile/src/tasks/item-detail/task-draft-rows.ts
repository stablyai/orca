import { durableDraftRowKey } from '../../drafts/durable-draft-rows'
import {
  loadDurableDraftFields,
  persistDurableDraftFields,
  readDurableDraftFields,
  updateDurableDraftField,
  useDurableDraftField
} from '../../drafts/durable-draft-fields'
import { taskItemIdentity } from './github-task-identity'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'

// Tasks rows belong to a computer, not a workspace (`''` worktree part).
function taskCommentDraftKey(hostId: string, id: string): string {
  return durableDraftRowKey(hostId, 'taskComment', '', id)
}

/** The open item's comment box, kept per item. */
export function useTaskCommentDraft(hostId: string | undefined, item: ActionableTaskItem | null) {
  return useDurableDraftField(
    item && taskCommentDraftKey(hostId ?? '', taskItemIdentity(item)),
    'text'
  )
}

const carryingRows = new Set<string>()

/** Board rows kept comments of their own through v1.4.328; one left unsent moves to its item's box. */
export async function carryProjectRowCommentDraft(
  hostId: string,
  rowId: string,
  item: ActionableTaskItem
): Promise<void> {
  const from = taskCommentDraftKey(hostId, `githubProject:${rowId}`)
  // A second carry could put the text back after the first one's copy was sent.
  if (carryingRows.has(from)) {
    return
  }
  carryingRows.add(from)
  try {
    await carryCommentDraft(from, taskCommentDraftKey(hostId, taskItemIdentity(item)))
  } finally {
    carryingRows.delete(from)
  }
}

async function carryCommentDraft(from: string, to: string): Promise<void> {
  if (!(await loadDurableDraftFields(from))) {
    return
  }
  const old = readDurableDraftFields(from)
  const text = old.text ?? ''
  // A `posting:` field means the comment may already be on GitHub, so offering it again could post it twice.
  if (Object.keys(old).some((field) => field !== 'text')) {
    return
  }
  if (!text.trim() || !(await loadDurableDraftFields(to, undefined, 'retry'))) {
    return
  }
  updateDurableDraftField(to, 'text', (current) => (current.trim() ? current : text))
  if (readDurableDraftFields(to).text !== text) {
    return
  }
  // An edit made during the first save reads as unsaved; the second settles it.
  if ((await persistDurableDraftFields(to)) || (await persistDurableDraftFields(to))) {
    updateDurableDraftField(from, 'text', '')
  }
}

/** The New issue sheet's title and body and the repository they are for, kept until a create succeeds and read only
 *  once the sheet opens. */
export function useTaskCreateDraft(hostId: string, open: boolean) {
  const key = open ? durableDraftRowKey(hostId, 'taskCreate', '', '') : null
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
