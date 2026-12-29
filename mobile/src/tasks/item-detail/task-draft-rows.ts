import { durableDraftRowKey } from '../../drafts/durable-draft-rows'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  flushDurableDraftFields,
  loadDurableDraftFields,
  readDurableDraftFields,
  useDurableDraftField
} from '../../drafts/durable-draft-fields'
import { taskItemIdentity } from './github-task-identity'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'

// Tasks rows are host-scoped (`''` worktree part); the shell binds the host.
function taskCommentDraftKey(id: string): string {
  return durableDraftRowKey('taskComment', '', id)
}

const TASK_CREATE_DRAFT_KEY = durableDraftRowKey('taskCreate', '', '')

/** The open item's comment box, kept per item. */
export function useTaskCommentDraft(item: ActionableTaskItem | null) {
  return useDurableDraftField(item && taskCommentDraftKey(taskItemIdentity(item)), 'text')
}

const projectCommentKey = (row: GitHubProjectRow) => taskCommentDraftKey(`githubProject:${row.id}`)

export function flushProjectRowCommentDraft(row: GitHubProjectRow) {
  return flushDurableDraftFields(projectCommentKey(row))
}

/** A GitHub project row's comment box, kept per row. */
export function useProjectRowCommentDraft(
  row: GitHubProjectRow | null,
  field: 'text' | `posting:${string}` = 'text'
) {
  return useDurableDraftField(row && projectCommentKey(row), field)
}

/** The New issue sheet's title, body and Linear team, kept until a create succeeds and read only once the sheet opens. */
export function useTaskCreateDraft(open: boolean) {
  const key = open ? TASK_CREATE_DRAFT_KEY : null
  const [createTitle, setCreateTitle] = useDurableDraftField(key, 'title')
  const [createBody, setCreateBody] = useDurableDraftField(key, 'body')
  const [savedTeamId, saveTeamId] = useDurableDraftField(key, 'linearTeam')
  const [createTeamReady, setCreateTeamReady] = useState(false)
  // Only a hint for the next default, so it is not saved.
  const [lastCreateTeamId, setLastCreateTeamId] = useState('')
  const teamSetRef = useRef(false)
  useEffect(() => {
    if (!open) {
      return
    }
    let closed = false
    let loaded = false
    // A blank issue doesn't own the saved team, which may be of another workspace by now.
    const dropTeamIfBlank = () => {
      const { title = '', body = '', linearTeam } = readDurableDraftFields(TASK_CREATE_DRAFT_KEY)
      if (linearTeam && !title.trim() && !body.trim()) {
        setLastCreateTeamId(linearTeam)
        saveTeamId('')
      }
    }
    void loadDurableDraftFields(TASK_CREATE_DRAFT_KEY).then((readable) => {
      if (closed || !readable) {
        return
      }
      loaded = true
      if (!teamSetRef.current) {
        dropTeamIfBlank()
      }
      setCreateTeamReady(true)
    })
    return () => {
      closed = true
      teamSetRef.current = false
      setCreateTeamReady(false)
      if (loaded) {
        dropTeamIfBlank()
      }
    }
  }, [open, saveTeamId])
  const setCreateTeamId = useCallback(
    (teamId: string) => {
      teamSetRef.current = true
      setCreateTeamReady(true)
      saveTeamId(teamId)
    },
    [saveTeamId]
  )
  return {
    createTitle,
    setCreateTitle,
    createBody,
    setCreateBody,
    createTeamId: createTeamReady ? savedTeamId : '',
    setCreateTeamId,
    // False until the draft is read or a team is set.
    createTeamReady,
    lastCreateTeamId
  }
}

/** Deletes a keyed draft only if it still holds the trimmed text that was sent. */
export function deleteDraftIfUnchanged(
  current: Record<string, string>,
  key: string,
  sentTrimmedBody: string
): Record<string, string> {
  if ((current[key] ?? '').trim() !== sentTrimmedBody) {
    return current
  }
  const next = { ...current }
  delete next[key]
  return next
}
