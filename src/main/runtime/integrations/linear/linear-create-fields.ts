import { linearError } from '../../../linear/issues/context/linear-access-errors'
import type { LinearCreateFieldIntent } from './linear-create-field-intent'
import { resolveLinearCreateProject } from './linear-project-resolution'
import { resolveLinearLabelsForTeam } from './linear-label-resolution'
import { getLinearTeamStatesForWrite, resolveLinearAgentState } from './linear-state-resolution'
import { resolveLinearAssignee } from './linear-assignee-resolution'

export async function resolveLinearCreateFields(
  params: {
    state?: string
    assignee?: string
    priority?: number
    estimate?: number
    dueDate?: string
    labels?: string[]
    projectInput?: string
  },
  team: { id: string; workspaceId: string },
  signal?: AbortSignal
): Promise<LinearCreateFieldIntent> {
  signal?.throwIfAborted()
  const fields: LinearCreateFieldIntent = {}
  if (params.state) {
    const states = await getLinearTeamStatesForWrite(team.id, team.workspaceId, signal)
    const state = resolveLinearAgentState(params.state, states)
    if (!state) {
      throw linearError(
        'linear_invalid_state',
        `No workflow state exactly matched "${params.state}".`,
        { states: states.map(({ id, name, type }) => ({ id, name, type })) }
      )
    }
    fields.stateId = state.id
  }
  if (params.assignee) {
    fields.assigneeId = await resolveLinearAssignee(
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
  if (params.labels && params.labels.length > 0) {
    const labels = await resolveLinearLabelsForTeam(
      team.id,
      params.labels,
      team.workspaceId,
      signal
    )
    fields.labelIds = labels.map((label) => label.id)
  }
  if (params.projectInput) {
    const project = await resolveLinearCreateProject(params.projectInput, team, signal)
    fields.projectId = project.id
  }
  return fields
}
