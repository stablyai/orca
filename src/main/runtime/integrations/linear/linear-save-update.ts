import { linearError } from '../../../linear/issues/context/linear-access-errors'
import type { LinearIssueUpdate } from '../../../../shared/work-items/issue-mutation-types'
import type { getIssueByUuidForAgent as getLinearIssueByUuidForAgent } from '../../../linear/issues/linear-issue-lookups'
import type { LinearSaveIssueRequest } from '../../../../shared/linear/agent-access'
import { resolveLinearCreateProject } from './linear-project-resolution'
import { resolveLinearLabelsForIssue } from './linear-label-resolution'
import { getLinearTeamStatesForWrite, resolveLinearAgentState } from './linear-state-resolution'
import { resolveLinearAssignee } from './linear-assignee-resolution'
import type { RuntimeLinearCommandBase } from './runtime-linear-command-base'

export async function buildLinearSaveUpdate(
  params: LinearSaveIssueRequest,
  current: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
  workspaceId: string,
  resolveIssue: RuntimeLinearCommandBase['resolveLinearAgentWriteTarget'],
  signal?: AbortSignal
): Promise<LinearIssueUpdate> {
  signal?.throwIfAborted()
  const fields: LinearIssueUpdate = {}
  if (params.title !== undefined) {
    fields.title = params.title
  }
  if (params.description !== undefined) {
    fields.description = params.description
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
  if (params.state !== undefined) {
    const states = await getLinearTeamStatesForWrite(current.team.id, workspaceId, signal)
    const state = resolveLinearAgentState(params.state, states)
    if (!state) {
      throw linearError(
        'linear_invalid_state',
        `No workflow state exactly matched "${params.state}".`
      )
    }
    fields.stateId = state.id
  }
  if (params.assignee !== undefined) {
    fields.assigneeId =
      params.assignee === null
        ? null
        : await resolveLinearAssignee(params.assignee, current.team.id, workspaceId, signal)
  }
  if (params.labels !== undefined) {
    if (params.labels.length === 0) {
      fields.labelIds = []
    } else {
      const labels = await resolveLinearLabelsForIssue(current, params.labels, workspaceId, signal)
      fields.labelIds = labels.map((label) => label.id)
    }
  }
  if (params.project !== undefined) {
    fields.projectId =
      params.project === null
        ? null
        : (
            await resolveLinearCreateProject(
              params.project,
              {
                id: current.team.id,
                workspaceId
              },
              signal
            )
          ).id
  }
  if (params.parentId !== undefined) {
    fields.parentId =
      params.parentId === null
        ? null
        : (
            await resolveIssue(
              {
                input: params.parentId,
                workspaceId,
                context: params.context
              },
              signal
            )
          ).issue.id
    if (fields.parentId === current.id) {
      throw linearError('linear_invalid_parent', 'An issue cannot be its own parent.')
    }
  }
  return fields
}
