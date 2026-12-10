import { clampLinearSearchLimit } from '../../../../shared/linear/agent-access'
import { clampLinearIssueListLimit } from '../../../../shared/linear/issue-read-limits'
import { listIssues as listLinearIssues } from '../../../linear/issues/linear-issue-listing'
import { listMcpIssues } from '../../../linear/issues/mcp-issue-list'
import { listProjects as listLinearProjects } from '../../../linear/projects/linear-project-queries'
import {
  getTeamMembersOrThrow as getLinearTeamMembersOrThrow,
  listTeamsForAgent as listLinearTeamsForAgent
} from '../../../linear/teams/linear-team-queries'
import { sanitizeLinearErrorMessage } from '../../../linear/issues/context/linear-access-errors'
import { requireConnectedWorkspaces } from '../../../linear/issues/context/linear-connected-workspaces'
import type { LinearIssueListFilter } from '../../../../shared/linear/agent-access'
import type {
  LinearIssueListResult,
  LinearProjectListResult,
  LinearTeamLabelsResult,
  LinearTeamListResult,
  LinearTeamMembersResult,
  LinearTeamStatesResult,
  LinearUserSummary
} from '../../../../shared/linear/agent-result-types'
import type { LinearTeamMemberNode } from '../../../linear/requests/linear-graphql-client'
import type {
  LinearMcpIssueListRequest,
  LinearMcpIssueListResult
} from '../../../../shared/linear/mcp-issue-list'
import { RuntimeLinearContextCommands } from './runtime-linear-context-commands'
import { linearPriorityLabel } from '../../../../shared/linear/priority-label'

/** The member fields an agent uses to pick an assignee. Keeps name and email so a nickname
 *  displayName does not hide the real person from an agent asked to assign to their name. */
export function linearTeamMemberSummary(member: LinearTeamMemberNode): LinearUserSummary {
  return {
    id: member.id,
    displayName: member.displayName,
    name: member.name,
    email: member.email,
    avatarUrl: member.avatarUrl
  }
}

export class RuntimeLinearReadCommands extends RuntimeLinearContextCommands {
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
        code: this.linearWorkspaceErrorCode(error.type),
        message: sanitizeLinearErrorMessage(error.message)
      }))
      return {
        teams: result.teams.map((team) => this.linearTeamSummary(team)),
        meta: {
          workspaceId: params.workspaceId,
          returned: result.teams.length,
          partial: workspaceErrors.length > 0,
          workspaceErrors
        }
      }
    } catch (error) {
      throw this.mapLinearReadFailure(error)
    }
  }

  async linearTeamMembersForAgents(params: {
    teamInput: string
    workspaceId?: string
  }): Promise<LinearTeamMembersResult> {
    const team = await this.resolveLinearTeamInput(params.teamInput, params.workspaceId)
    try {
      const members = await getLinearTeamMembersOrThrow(team.id, team.workspaceId)
      return {
        team: this.linearTeamSummary(team),
        members: members.map(linearTeamMemberSummary),
        meta: { workspaceId: team.workspaceId, returned: members.length }
      }
    } catch (error) {
      throw this.mapLinearReadFailure(error)
    }
  }

  async linearTeamStatesForAgents(params: {
    teamInput: string
    workspaceId?: string
  }): Promise<LinearTeamStatesResult> {
    const team = await this.resolveLinearTeamInput(params.teamInput, params.workspaceId)
    const states = await this.getLinearTeamStatesForWrite(team.id, team.workspaceId)
    return {
      team: this.linearTeamSummary(team),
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
    const team = await this.resolveLinearTeamInput(params.teamInput, params.workspaceId)
    const labels = await this.getLinearTeamLabelsForWrite(team.id, team.workspaceId)
    return {
      team: this.linearTeamSummary(team),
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
        code: this.linearWorkspaceErrorCode(error.type),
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
      throw this.mapLinearReadFailure(error)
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
      ? await this.resolveLinearTeamInput(params.teamInput, params.workspaceId)
      : null
    const workspaceId = team?.workspaceId ?? params.workspaceId
    try {
      const result = await listLinearIssues(filter, limit, workspaceId, {
        teamId: team?.id,
        summaryOnly: true,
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
          ...(team ? { team: this.linearTeamSummary(team) } : {}),
          limit,
          returned: result.items.length,
          hasMore: result.hasMore === true,
          partial: (result.errors?.length ?? 0) > 0,
          workspaceErrors: (result.errors ?? []).map((error) => ({
            workspace: { id: error.workspaceId, name: error.workspaceName ?? error.workspaceId },
            code: this.linearWorkspaceErrorCode(error.type),
            message: sanitizeLinearErrorMessage(error.message)
          }))
        }
      }
    } catch (error) {
      throw this.mapLinearReadFailure(error)
    }
  }

  async linearMcpIssueList(params: LinearMcpIssueListRequest): Promise<LinearMcpIssueListResult> {
    try {
      return await listMcpIssues(params)
    } catch (error) {
      throw this.mapLinearReadFailure(error)
    }
  }
}
