import { linearError } from '../../../linear/issues/context/linear-access-errors'
import {
  linearCreateTemplateApplied,
  type LinearCreateFieldIntent
} from './linear-create-field-intent'
import { resolveLinearCreateProject } from './linear-project-resolution'
import { resolveLinearLabelsForTeam } from './linear-label-resolution'
import { getLinearTeamStatesForWrite, resolveLinearAgentState } from './linear-state-resolution'
import { resolveLinearAssignee } from './linear-assignee-resolution'

export async function resolveLinearCreateFields(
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
  if (params.assignee === null) {
    fields.assigneeId = null
  } else if (params.assignee) {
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
  if (params.labels !== undefined) {
    fields.labelIds =
      params.labels.length > 0
        ? (await resolveLinearLabelsForTeam(team.id, params.labels, team.workspaceId, signal)).map(
            (label) => label.id
          )
        : []
  }
  if (params.projectInput === null) {
    fields.projectId = null
  } else if (params.projectInput) {
    const project = await resolveLinearCreateProject(params.projectInput, team, signal)
    fields.projectId = project.id
  }
  return fields
}
