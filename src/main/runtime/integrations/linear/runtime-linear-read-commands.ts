import { clampLinearIssueListLimit } from '#shared/linear/issue-read-limits'
import { requireConnectedWorkspaces } from '../../../linear/issues/context/linear-connected-workspaces'
import { readLinearIssueContext } from '../../../linear/issues/context/read-issue-context'
import { searchLinearIssuesForAgents } from '../../../linear/issues/context/issue-context-resolution'
import type {
  LinearIssueRequest,
  LinearIssueListFilter,
  LinearErrorCode
} from '#shared/linear/agent-access'
import type { LinearWorkspaceError } from '#shared/linear/workspace-types'
import { listIssues as listLinearIssues } from '../../../linear/issues/linear-issue-listing'
import { sanitizeLinearErrorMessage } from '../../../linear/issues/context/linear-access-errors'
import { listProjects as listLinearProjects } from '../../../linear/projects/linear-project-queries'
import { clampLinearSearchLimit } from '#shared/linear/agent-access'
import { listMcpIssues } from '../../../linear/issues/mcp-issue-list'
import {
  getTeamMembersOrThrow as getLinearTeamMembersOrThrow,
  listTeamsForAgent as listLinearTeamsForAgent
} from '../../../linear/teams/linear-team-queries'
import type {
  LinearIssueListResult,
  LinearProjectListResult,
  LinearTeamLabelsResult,
  LinearTeamListResult,
  LinearTeamMembersResult,
  LinearTeamStatesResult
} from '#shared/linear/agent-result-types'
import type {
  LinearMcpIssueListRequest,
  LinearMcpIssueListResult
} from '#shared/linear/mcp-issue-list'
import { linearPriorityLabel } from '#shared/linear/priority-label'
import { mapLinearReadFailure } from './linear-read-failure'
import { resolveLinearTeamInput } from './linear-team-resolution'
import { getLinearTeamLabelsForWrite } from './linear-label-resolution'
import { getLinearTeamStatesForWrite } from './linear-state-resolution'
import { RuntimeLinearCommandBase } from './runtime-linear-command-base'

export class RuntimeLinearReadCommands extends RuntimeLinearCommandBase {
  async linearSearchForAgents(args: {
    query: string
    limit?: number
    workspaceId?: (string & {}) | 'all'
  }): ReturnType<typeof searchLinearIssuesForAgents> {
    return searchLinearIssuesForAgents(args)
  }

  linearIssueContext(request: LinearIssueRequest): ReturnType<typeof readLinearIssueContext> {
    return readLinearIssueContext(request, (context) => this.linearResolveCurrentIssue(context))
  }

  async linearTeamListForAgents(params: {
    workspaceId?: (string & {}) | 'all'
  }): Promise<LinearTeamListResult> {
    try {
      const result = await listLinearTeamsForAgent(params.workspaceId)
      if (result.teams.length === 0 && result.errors.length === 0) {
        await requireConnectedWorkspaces()
      }
      const workspaceErrors = result.errors.map((error) => ({
        workspace: { id: error.workspaceId, name: error.workspaceName ?? error.workspaceId },
        code: linearWorkspaceErrorCode(error.type),
        message: sanitizeLinearErrorMessage(error.message)
      }))
      return {
        teams: result.teams.map((team) => linearTeamSummary(team)),
        meta: {
          workspaceId: params.workspaceId,
          returned: result.teams.length,
          partial: workspaceErrors.length > 0,
          workspaceErrors
        }
      }
    } catch (error) {
      throw mapLinearReadFailure(error)
    }
  }

  async linearTeamMembersForAgents(params: {
    teamInput: string
    workspaceId?: string
  }): Promise<LinearTeamMembersResult> {
    const team = await resolveLinearTeamInput(params.teamInput, params.workspaceId)
    try {
      const members = await getLinearTeamMembersOrThrow(team.id, team.workspaceId)
      return {
        team: linearTeamSummary(team),
        members,
        meta: { workspaceId: team.workspaceId, returned: members.length }
      }
    } catch (error) {
      throw mapLinearReadFailure(error)
    }
  }

  async linearTeamStatesForAgents(params: {
    teamInput: string
    workspaceId?: string
  }): Promise<LinearTeamStatesResult> {
    const team = await resolveLinearTeamInput(params.teamInput, params.workspaceId)
    const states = await getLinearTeamStatesForWrite(team.id, team.workspaceId)
    return {
      team: linearTeamSummary(team),
      states: states.map((state) => ({
        id: state.id,
        name: state.name,
        type: state.type,
        color: state.color,
        position: state.position
      })),
      meta: { workspaceId: team.workspaceId, returned: states.length }
    }
  }

  async linearTeamLabelsForAgents(params: {
    teamInput: string
    workspaceId?: string
  }): Promise<LinearTeamLabelsResult> {
    const team = await resolveLinearTeamInput(params.teamInput, params.workspaceId)
    const labels = await getLinearTeamLabelsForWrite(team.id, team.workspaceId)
    return {
      team: linearTeamSummary(team),
      labels: labels.map((label) => ({ id: label.id, name: label.name, color: label.color })),
      meta: { workspaceId: team.workspaceId, returned: labels.length }
    }
  }

  async linearProjectListForAgents(
    params: {
      query?: string
      limit?: number
      workspaceId?: (string & {}) | 'all'
    },
    signal?: AbortSignal
  ): Promise<LinearProjectListResult> {
    // An omitted limit lists every project; an explicit one keeps its clamp.
    const limit = params.limit === undefined ? null : clampLinearSearchLimit(params.limit)
    try {
      const result = await listLinearProjects(params.query, limit, params.workspaceId, true, {
        signal,
        summaryOnly: true
      })
      const projects = result.items.slice(0, limit ?? undefined).map((project) => ({
        id: project.id,
        name: project.name,
        ...(project.url ? { url: project.url } : {}),
        ...(project.workspaceId ? { workspaceId: project.workspaceId } : {}),
        ...(project.workspaceName ? { workspaceName: project.workspaceName } : {}),
        ...(project.teams ? { teams: project.teams } : {})
      }))
      const workspaceErrors = (result.errors ?? []).map((error) => ({
        workspace: { id: error.workspaceId, name: error.workspaceName ?? error.workspaceId },
        code: linearWorkspaceErrorCode(error.type),
        message: sanitizeLinearErrorMessage(error.message)
      }))
      const hasMore = result.hasMore === true || result.items.length > projects.length
      if (projects.length === 0 && !hasMore && !result.errors?.length) {
        await requireConnectedWorkspaces()
      }
      return {
        projects,
        truncated: hasMore,
        meta: {
          query: params.query,
          workspaceId: params.workspaceId,
          limit,
          returned: projects.length,
          hasMore,
          partial: workspaceErrors.length > 0,
          workspaceErrors
        }
      }
    } catch (error) {
      throw mapLinearReadFailure(error)
    }
  }

  async linearIssueListForAgents(
    params: {
      filter?: LinearIssueListFilter
      teamInput?: string
      limit?: number
      workspaceId?: (string & {}) | 'all'
    },
    signal?: AbortSignal
  ): Promise<LinearIssueListResult> {
    const filter = params.filter ?? 'assigned'
    // An omitted limit lists every match; an explicit one keeps its clamp.
    const limit = params.limit === undefined ? null : clampLinearIssueListLimit(params.limit)
    const team = params.teamInput
      ? await resolveLinearTeamInput(params.teamInput, params.workspaceId)
      : null
    const workspaceId = team?.workspaceId ?? params.workspaceId
    try {
      const result = await listLinearIssues(filter, limit, workspaceId, {
        teamId: team?.id,
        summaryOnly: true,
        reportUnreadableWorkspaces: true,
        signal
      })
      if (result.items.length === 0 && !result.hasMore && !result.errors?.length) {
        await requireConnectedWorkspaces()
      }
      return {
        issues: result.items.map((issue) => ({
          id: issue.id,
          identifier: issue.identifier,
          title: issue.title,
          url: issue.url,
          state: issue.state,
          team: issue.team,
          project: issue.project ?? null,
          assignee: issue.assignee ?? null,
          priority: issue.priority,
          priorityLabel: linearPriorityLabel(issue.priority),
          estimate: issue.estimate,
          dueDate: issue.dueDate,
          updatedAt: issue.updatedAt,
          workspace: {
            id: issue.workspaceId ?? workspaceId ?? '',
            name: issue.workspaceName ?? issue.workspaceId ?? workspaceId ?? ''
          }
        })),
        truncated: result.hasMore === true,
        meta: {
          filter,
          workspaceId,
          ...(team ? { team: linearTeamSummary(team) } : {}),
          limit,
          returned: result.items.length,
          hasMore: result.hasMore === true,
          partial: (result.errors?.length ?? 0) > 0,
          workspaceErrors: (result.errors ?? []).map((error) => ({
            workspace: { id: error.workspaceId, name: error.workspaceName ?? error.workspaceId },
            code: linearWorkspaceErrorCode(error.type),
            message: sanitizeLinearErrorMessage(error.message)
          }))
        }
      }
    } catch (error) {
      throw mapLinearReadFailure(error)
    }
  }

  async linearMcpIssueList(params: LinearMcpIssueListRequest): Promise<LinearMcpIssueListResult> {
    try {
      return await listMcpIssues(params)
    } catch (error) {
      throw mapLinearReadFailure(error)
    }
  }
}

// Why: a read must never report `linear_write_failed`; matches the view-list mapper for the same error type.
function linearWorkspaceErrorCode(type: LinearWorkspaceError['type']): LinearErrorCode {
  switch (type) {
    case 'auth':
      return 'linear_auth_expired'
    case 'rate_limited':
      return 'linear_rate_limited'
    case 'network':
      return 'linear_network_error'
    case 'unknown':
      return 'linear_partial'
  }
}

function linearTeamSummary(team: {
  id: string
  name: string
  key: string
  url?: string
  workspaceId?: string
  workspaceName?: string
}): {
  id: string
  name: string
  key: string
  url?: string
  workspace?: { id: string; name: string }
} {
  return {
    id: team.id,
    name: team.name,
    key: team.key,
    ...(team.url ? { url: team.url } : {}),
    ...(team.workspaceId
      ? { workspace: { id: team.workspaceId, name: team.workspaceName ?? team.workspaceId } }
      : {})
  }
}
