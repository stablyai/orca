import { useCallback, useEffect, useState, type SetStateAction } from 'react'
import { isTaskProvider, type TaskProvider } from '#shared/work-items/task-providers'
import { durableDraftRowKey } from '../../drafts/durable-draft-rows'
import {
  isDurableDraftLoaded,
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

/** Keep the tracker with the text, including edits made while an earlier create was in flight. */
export function updateTaskCreateText(
  key: string | null,
  field: 'title' | 'body',
  update: SetStateAction<string>,
  source?: TaskProvider
) {
  if (!key) {
    return
  }
  updateDurableDraftField(key, field, update)
  // After a failed read, a retry must not splice an older issue into the one being typed.
  if (!isDurableDraftLoaded(key)) {
    updateDurableDraftField(key, field === 'title' ? 'body' : 'title', (current) => current)
  }
  const { title, body } = readDurableDraftFields(key)
  if (!title && !body) {
    updateDurableDraftField(key, 'source', '')
    updateDurableDraftField(key, 'repo', '')
  } else if (source) {
    updateDurableDraftField(key, 'source', source)
  }
}

// A keystroke may just have added the first character or removed the last one.
function keepTaskCreateTarget(key: string | null, field: 'repo' | 'source', value: string) {
  if (!key) {
    return
  }
  const { title, body } = readDurableDraftFields(key)
  if (title || body) {
    updateDurableDraftField(key, field, value)
  }
}

export function useTaskCreateDraft(hostId: string, open: boolean) {
  const key = open ? durableDraftRowKey(hostId, 'taskCreate', '', '') : null
  const [createTitle] = useDurableDraftField(key, 'title')
  const [createBody] = useDurableDraftField(key, 'body')
  const [repoId] = useDurableDraftField(key, 'repo')
  const [source] = useDurableDraftField(key, 'source')
  const [settledKey, setSettledKey] = useState<string | null>(null)
  const [lastKey, setLastKey] = useState<string | null>(key)
  if (lastKey !== key) {
    setLastKey(key)
    setSettledKey(null)
  }
  const createDraftPending = key !== null && key !== settledKey && !isDurableDraftLoaded(key)
  useEffect(() => {
    if (!key || !createDraftPending) {
      return
    }
    let stale = false
    // A failed read still leaves the sheet usable with an in-memory draft.
    void loadDurableDraftFields(key).then(() => {
      if (!stale) {
        setSettledKey(key)
      }
    })
    return () => {
      stale = true
    }
  }, [key, createDraftPending])
  const setCreateDraftRepoId = useCallback(
    (repo: string) => keepTaskCreateTarget(key, 'repo', repo),
    [key]
  )
  const hasText = createTitle || createBody
  return {
    createDraftPending,
    createTitle,
    setCreateTitle: (update: SetStateAction<string>, tracker?: TaskProvider) =>
      updateTaskCreateText(key, 'title', update, tracker),
    createBody,
    setCreateBody: (update: SetStateAction<string>, tracker?: TaskProvider) =>
      updateTaskCreateText(key, 'body', update, tracker),
    createDraftSource: hasText && isTaskProvider(source) && source !== 'jira' ? source : undefined,
    setCreateDraftSource: (tracker: TaskProvider) => keepTaskCreateTarget(key, 'source', tracker),
    createDraftRepoId: hasText ? repoId : '',
    setCreateDraftRepoId
  }
}
