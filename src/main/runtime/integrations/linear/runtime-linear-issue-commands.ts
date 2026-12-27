import type { LinearWorkspaceSelection } from '../../../../shared/linear/workspace-types'
import { clampLinearIssueListLimit } from '../../../../shared/linear/issue-read-limits'
import {
  searchIssues as searchLinearIssues,
  getIssue as getLinearIssue
} from '../../../linear/issues/linear-issue-lookups'
import { addIssueComment as addLinearIssueComment } from '../../../linear/issues/linear-issue-comments'
import {
  createIssue as createLinearIssue,
  updateIssue as updateLinearIssue
} from '../../../linear/issues/linear-issue-mutations'
import { listIssues as listLinearIssues } from '../../../linear/issues/linear-issue-listing'
import type { LinearIssueUpdate } from '../../../../shared/work-items/issue-mutation-types'
import type { LinearListFilter } from '../../../linear/issues/linear-issue-listing'
import type { LinearIssueListOptions } from '../../../linear/issues/linear-issue-query-documents'

export class RuntimeLinearIssueCommands {
  async linearSearchIssues(
    query: string,
    limit = 20,
    workspaceId?: LinearWorkspaceSelection,
    attributeFilter?: LinearIssueListOptions['attributeFilter']
  ): ReturnType<typeof searchLinearIssues> {
    return searchLinearIssues(
      query,
      Math.min(Math.max(1, limit), 50),
      workspaceId,
      attributeFilter ?? undefined
    )
  }

  async linearListIssues(
    filter?: LinearListFilter,
    limit = 20,
    workspaceId?: LinearWorkspaceSelection,
    options?: LinearIssueListOptions
  ): ReturnType<typeof listLinearIssues> {
    return listLinearIssues(filter, clampLinearIssueListLimit(limit), workspaceId, options)
  }

  async linearCreateIssue(
    teamId: string,
    title: string,
    description?: string,
    workspaceId?: string,
    parentIssueId?: string,
    projectId?: string | null,
    options?: {
      stateId?: string
      priority?: number
      estimate?: number | null
      dueDate?: string | null
      assigneeId?: string | null
      labelIds?: string[]
    }
  ): ReturnType<typeof createLinearIssue> {
    return createLinearIssue(teamId, title, description, workspaceId, {
      parentId: parentIssueId,
      projectId,
      ...options
    })
  }

  linearGetIssue(id: string, workspaceId?: string): ReturnType<typeof getLinearIssue> {
    return getLinearIssue(id, workspaceId)
  }

  async linearUpdateIssue(
    id: string,
    updates: LinearIssueUpdate,
    workspaceId?: string
  ): ReturnType<typeof updateLinearIssue> {
    return updateLinearIssue(id, updates, workspaceId)
  }

  async linearAddIssueComment(
    issueId: string,
    body: string,
    workspaceId?: string
  ): ReturnType<typeof addLinearIssueComment> {
    return addLinearIssueComment(issueId, body, workspaceId)
  }
}
