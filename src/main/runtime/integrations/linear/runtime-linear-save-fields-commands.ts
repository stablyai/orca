import type { getIssueByUuidForAgent as getLinearIssueByUuidForAgent } from '../../../linear/issues/linear-issue-lookups'
import type { LinearIssueUpdate } from '../../../../shared/work-items/issue-mutation-types'
import {
  linearCreateTemplateApplied,
  type LinearCreateFieldIntent
} from './linear-create-field-intent'
import { sameStringSet } from './linear-label-id-equality'
import { linearError } from '../../../linear/issues/context/linear-access-errors'
import { RuntimeLinearTaskFieldCommands } from './runtime-linear-task-fields-commands'

export class RuntimeLinearSaveFieldCommands extends RuntimeLinearTaskFieldCommands {
  public async linearIssueMatchesIntent(
    issue: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
    fields: LinearIssueUpdate,
    descriptionKey: 'source' | 'markdown'
  ): Promise<boolean> {
    if (!this.linearSavedIssueFieldsMatchIntent(issue, fields)) {
      return false
    }
    const description = issue.description ?? ''
    if (fields.description === undefined || description === fields.description) {
      return true
    }
    // Why dynamic: keeps the Markdown parser off startup while every bundle (Electron, orcad) inlines it.
    const comparison = await import('./linear-issue-description-comparison')
    const keyOf =
      descriptionKey === 'source'
        ? comparison.linearIssueDescriptionSourceKey
        : comparison.linearIssueDescriptionMarkdownKey
    return keyOf(description) === keyOf(fields.description)
  }

  private linearSavedIssueFieldsMatchIntent(
    issue: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
    fields: LinearIssueUpdate
  ): boolean {
    if (fields.title !== undefined && issue.title !== fields.title) {
      return false
    }
    if (fields.parentId !== undefined && (issue.parent?.id ?? null) !== fields.parentId) {
      return false
    }
    if (fields.stateId !== undefined && issue.state?.id !== fields.stateId) {
      return false
    }
    if (fields.assigneeId !== undefined && (issue.assignee?.id ?? null) !== fields.assigneeId) {
      return false
    }
    if (fields.priority !== undefined && issue.priority !== fields.priority) {
      return false
    }
    if (fields.estimate !== undefined && (issue.estimate ?? null) !== fields.estimate) {
      return false
    }
    if (fields.dueDate !== undefined && (issue.dueDate ?? null) !== fields.dueDate) {
      return false
    }
    if (fields.projectId !== undefined && (issue.project?.id ?? null) !== fields.projectId) {
      return false
    }
    const issueLabelIds = issue.labelIds ?? issue.labels?.map((label) => label.id) ?? []
    return fields.labelIds === undefined || sameStringSet(issueLabelIds, fields.labelIds)
  }

  public async resolveLinearCreateFields(
    params: {
      state?: string
      assignee?: string | null
      priority?: number
      estimate?: number | null
      dueDate?: string | null
      labels?: string[]
      projectInput?: string | null
      templateId?: string
      useDefaultTemplate?: boolean
    },
    team: { id: string; workspaceId: string },
    signal?: AbortSignal
  ): Promise<LinearCreateFieldIntent> {
    signal?.throwIfAborted()
    const fields: LinearCreateFieldIntent = {
      templateApplied: linearCreateTemplateApplied(params)
    }
    if (params.state) {
      const states = await this.getLinearTeamStatesForWrite(team.id, team.workspaceId, signal)
      const state = this.resolveLinearAgentState(params.state, states)
      if (!state) {
        throw linearError(
          'linear_invalid_state',
          `No workflow state exactly matched "${params.state}".`,
          { states: states.map(({ id, name, type }) => ({ id, name, type })) }
        )
      }
      fields.stateId = state.id
    }
    if (params.assignee === null) {
      fields.assigneeId = null
    } else if (params.assignee) {
      fields.assigneeId = await this.resolveLinearAssignee(
        params.assignee,
        team.id,
        team.workspaceId,
        signal
      )
    }
    if (params.priority !== undefined) {
      fields.priority = params.priority
    }
    if (params.estimate !== undefined) {
      fields.estimate = params.estimate
    }
    if (params.dueDate !== undefined) {
      fields.dueDate = params.dueDate
    }
    if (params.labels !== undefined) {
      fields.labelIds =
        params.labels.length > 0
          ? (
              await this.resolveLinearLabelsForTeam(
                team.id,
                params.labels,
                team.workspaceId,
                signal
              )
            ).map((label) => label.id)
          : []
    }
    if (params.projectInput === null) {
      fields.projectId = null
    } else if (params.projectInput) {
      const project = await this.resolveLinearCreateProject(params.projectInput, team, signal)
      fields.projectId = project.id
    }
    return fields
  }
}
