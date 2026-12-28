import { useCallback, useState } from 'react'
import { useProjectRowCommentDraft } from '../item-detail/task-draft-rows'
import type { GitHubAssignableUser } from '../mobile-tasks-provider-detail-types'
import type {
  GitHubIssueType,
  GitHubProjectRow,
  GitHubProjectTable
} from '../mobile-tasks-view-state-types'
import { editableProjectFields, projectFieldDraftValue } from './mobile-tasks-project-fields'

/** Everything the editors of the open board row hold: typed text, the choices to pick from, and one busy mark. */
export function useProjectRowEditorState(row: GitHubProjectRow | null) {
  const [projectTitleDraft, setProjectTitleDraft] = useState('')
  const [projectBodyDraft, setProjectBodyDraft] = useState('')
  const [projectCommentDraft, setProjectCommentDraft] = useProjectRowCommentDraft(row)
  const [projectEditingCommentId, setProjectEditingCommentId] = useState<string | null>(null)
  const [projectEditingCommentDraft, setProjectEditingCommentDraft] = useState('')
  const [projectReviewersDraft, setProjectReviewersDraft] = useState('')
  const [projectFieldDrafts, setProjectFieldDrafts] = useState<Record<string, string>>({})
  const [projectAvailableLabels, setProjectAvailableLabels] = useState<string[]>([])
  const [projectLabelsLoading, setProjectLabelsLoading] = useState(false)
  const [projectLabelsError, setProjectLabelsError] = useState('')
  const [projectAssignableUsers, setProjectAssignableUsers] = useState<GitHubAssignableUser[]>([])
  const [projectAssignableUsersLoading, setProjectAssignableUsersLoading] = useState(false)
  const [projectAssignableUsersError, setProjectAssignableUsersError] = useState('')
  const [projectIssueTypes, setProjectIssueTypes] = useState<GitHubIssueType[]>([])
  const [projectIssueTypesLoading, setProjectIssueTypesLoading] = useState(false)
  const [projectIssueTypesError, setProjectIssueTypesError] = useState('')
  const [projectMutating, setProjectMutating] = useState(false)

  // The comment box is not reset: it is kept per row in its draft row.
  const resetProjectRowDrafts = useCallback(
    (openRow: GitHubProjectRow | null, table: GitHubProjectTable | null): void => {
      setProjectTitleDraft(openRow?.content.title ?? '')
      setProjectBodyDraft(openRow?.content.body ?? '')
      setProjectEditingCommentId(null)
      setProjectEditingCommentDraft('')
      setProjectReviewersDraft('')
      setProjectFieldDrafts(
        openRow
          ? Object.fromEntries(
              editableProjectFields(table).map((field) => [
                field.id,
                projectFieldDraftValue(openRow, field)
              ])
            )
          : {}
      )
    },
    []
  )
  return {
    projectTitleDraft,
    setProjectTitleDraft,
    projectBodyDraft,
    setProjectBodyDraft,
    projectCommentDraft,
    setProjectCommentDraft,
    projectEditingCommentId,
    setProjectEditingCommentId,
    projectEditingCommentDraft,
    setProjectEditingCommentDraft,
    projectReviewersDraft,
    setProjectReviewersDraft,
    projectFieldDrafts,
    setProjectFieldDrafts,
    projectAvailableLabels,
    setProjectAvailableLabels,
    projectLabelsLoading,
    setProjectLabelsLoading,
    projectLabelsError,
    setProjectLabelsError,
    projectAssignableUsers,
    setProjectAssignableUsers,
    projectAssignableUsersLoading,
    setProjectAssignableUsersLoading,
    projectAssignableUsersError,
    setProjectAssignableUsersError,
    projectIssueTypes,
    setProjectIssueTypes,
    projectIssueTypesLoading,
    setProjectIssueTypesLoading,
    projectIssueTypesError,
    setProjectIssueTypesError,
    projectMutating,
    setProjectMutating,
    resetProjectRowDrafts
  }
}

export type ProjectRowEditorState = ReturnType<typeof useProjectRowEditorState>
