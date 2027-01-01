import { useCallback } from 'react'
import { toast } from 'sonner'
import { projectViewErrorMessage } from '@/lib/work-items/github/project-view-error-copy'
import { rejectedProjectEdit } from '../auth-errors/rejected-project-edit'
import type {
  GitHubIssueType,
  GitHubProjectFieldMutationValue,
  GitHubProjectRow
} from '../../../../../shared/github/projects/project-types'
import { appStoreActions } from '@/store/actions'

export function useProjectRowMutations(currentCacheKey: string | null) {
  const patchProjectIssueOrPr = appStoreActions.patchProjectIssueOrPr
  const patchProjectRowIssueType = appStoreActions.patchProjectRowIssueType
  const updateProjectFieldValue = appStoreActions.updateProjectFieldValue
  const clearProjectFieldValue = appStoreActions.clearProjectFieldValue
  const editAssignees = useCallback(
    async (row: GitHubProjectRow, add: string[], remove: string[]) => {
      if (!currentCacheKey) {
        return
      }
      const result = await patchProjectIssueOrPr(currentCacheKey, row.id, {
        ...(add.length ? { addAssignees: add } : {}),
        ...(remove.length ? { removeAssignees: remove } : {})
      }).catch(rejectedProjectEdit)
      if (!result.ok) {
        toast.error(projectViewErrorMessage(result.error))
      }
    },
    [currentCacheKey, patchProjectIssueOrPr]
  )
  const editLabels = useCallback(
    async (row: GitHubProjectRow, add: string[], remove: string[]) => {
      if (!currentCacheKey) {
        return
      }
      const result = await patchProjectIssueOrPr(currentCacheKey, row.id, {
        ...(add.length ? { addLabels: add } : {}),
        ...(remove.length ? { removeLabels: remove } : {})
      }).catch(rejectedProjectEdit)
      if (!result.ok) {
        toast.error(projectViewErrorMessage(result.error))
      }
    },
    [currentCacheKey, patchProjectIssueOrPr]
  )
  const editIssueType = useCallback(
    async (row: GitHubProjectRow, issueType: GitHubIssueType | null) => {
      if (!currentCacheKey) {
        return
      }
      const result = await patchProjectRowIssueType(currentCacheKey, row.id, issueType).catch(
        rejectedProjectEdit
      )
      if (!result.ok) {
        toast.error(projectViewErrorMessage(result.error))
      }
    },
    [currentCacheKey, patchProjectRowIssueType]
  )
  const editField = useCallback(
    async (
      row: GitHubProjectRow,
      fieldId: string,
      value: GitHubProjectFieldMutationValue | null
    ) => {
      if (!currentCacheKey) {
        return
      }
      const result = value
        ? await updateProjectFieldValue(currentCacheKey, row.id, fieldId, value)
        : await clearProjectFieldValue(currentCacheKey, row.id, fieldId)
      if (!result.ok) {
        toast.error(projectViewErrorMessage(result.error))
      }
    },
    [clearProjectFieldValue, currentCacheKey, updateProjectFieldValue]
  )
  return { editAssignees, editLabels, editIssueType, editField }
}
