import { isLinearUuid } from '../../../../shared/linear/uuid'
import {
  createProjectForAgent as createLinearProjectForAgent,
  getProject as getLinearProject,
  listProjectsByExactName as listLinearProjectsByExactName,
  listProjects as listLinearProjects
} from '../../../linear/projects/linear-project-queries'
import { listProjectTeams as listLinearProjectTeams } from '../../../linear/projects/linear-project-team-queries'
import { getViewerForWorkspaceOrThrow as getLinearViewerForWorkspaceOrThrow } from '../../../linear/teams/linear-team-queries'
import { linearError } from '../../../linear/issues/context/linear-access-errors'
import type { LinearProjectSummary } from '../../../../shared/linear/project-types'
import {
  LINEAR_SEARCH_MAX_LIMIT,
  LINEAR_WRITE_BODY_CAP,
  type LinearProjectCreateRequest
} from '../../../../shared/linear/agent-access'
import type { LinearProjectCreateResult } from '../../../../shared/linear/agent-result-types'
import { quotePosixShellUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import { RuntimeLinearTeamWriteCommands } from './runtime-linear-team-write-commands'

export class RuntimeLinearProjectWriteCommands extends RuntimeLinearTeamWriteCommands {
  async linearProjectCreateForAgents(
    params: LinearProjectCreateRequest,
    cancellation?: AbortSignal
  ): Promise<LinearProjectCreateResult> {
    if ((params.content?.length ?? 0) > LINEAR_WRITE_BODY_CAP) {
      throw linearError('linear_body_too_large', 'Linear project body is too large.')
    }
    const name = params.name.trim()
    const { result: project } = await this.runLinearAgentAction(
      async (signal) => {
        const teams = await Promise.all(
          params.teamInputs.map((input) =>
            this.resolveLinearTeamInput(input.trim(), params.workspaceId, signal)
          )
        )
        const workspaceId = teams[0].workspaceId
        if (teams.some((team) => team.workspaceId !== workspaceId)) {
          throw linearError(
            'linear_workspace_ambiguous',
            "A project's teams must all be in one Linear workspace."
          )
        }
        return { teamIds: [...new Set(teams.map((team) => team.id))], workspaceId }
      },
      ({ teamIds, workspaceId }, options) =>
        createLinearProjectForAgent(
          {
            name,
            description: params.description?.trim() || undefined,
            content: params.content?.trim() || undefined,
            teamIds,
            priority: params.priority,
            startDate: params.startDate,
            targetDate: params.targetDate
          },
          workspaceId,
          options
        ),
      ({ workspaceId }, cause) =>
        linearError(
          'linear_write_unconfirmed',
          'Linear may have created the project, but Orca could not confirm it.',
          {
            nextSteps: [
              `Run \`orca linear project list --query ${quotePosixShellUnlessPlain(name)} --workspace ${quotePosixShellUnlessPlain(workspaceId)} --json\` before retrying.`
            ],
            ...(cause ? { cause } : {})
          }
        ),
      cancellation
    )
    return {
      project: {
        id: project.id,
        name: project.name,
        ...(project.url ? { url: project.url } : {}),
        ...(project.workspaceId ? { workspaceId: project.workspaceId } : {}),
        ...(project.workspaceName ? { workspaceName: project.workspaceName } : {}),
        ...(project.teams ? { teams: project.teams } : {})
      }
    }
  }

  public async resolveLinearCreateProject(
    input: string,
    team: { id: string; workspaceId: string },
    signal?: AbortSignal
  ): Promise<LinearProjectSummary> {
    signal?.throwIfAborted()
    const trimmed = input.trim()
    if (!trimmed) {
      throw linearError('linear_invalid_project', 'Pass a non-empty Linear project id or name.')
    }
    const byId = isLinearUuid(trimmed)
      ? await this.readLinearProjectByIdForCreate(trimmed, team.workspaceId, signal)
      : null
    if (byId) {
      await this.assertLinearProjectIncludesTeam(byId, team.id, team.workspaceId, trimmed, signal)
      return byId
    }
    const searchCandidates = await this.readLinearProjectsForCreate(
      trimmed,
      team.workspaceId,
      signal
    )
    const normalized = trimmed.toLowerCase()
    const idMatch = searchCandidates.find((project) => project.id.toLowerCase() === normalized)
    if (idMatch) {
      await this.assertLinearProjectIncludesTeam(
        idMatch,
        team.id,
        team.workspaceId,
        trimmed,
        signal
      )
      return idMatch
    }
    const slugMatch = searchCandidates.find(
      (project) => project.slugId?.toLowerCase() === normalized
    )
    if (slugMatch) {
      await this.assertLinearProjectIncludesTeam(
        slugMatch,
        team.id,
        team.workspaceId,
        trimmed,
        signal
      )
      return slugMatch
    }
    const nameMatches = await this.readLinearProjectsByExactNameForCreate(
      trimmed,
      team.workspaceId,
      signal
    )
    const compatibleNameMatches = await this.filterLinearProjectsForTeam(
      nameMatches,
      team.id,
      team.workspaceId,
      signal
    )
    if (compatibleNameMatches.length === 1) {
      return compatibleNameMatches[0]
    }
    if (compatibleNameMatches.length > 1) {
      throw linearError(
        'linear_invalid_project',
        `Multiple Linear projects exactly matched "${trimmed}".`,
        {
          projects: compatibleNameMatches.map((project) => ({
            id: project.id,
            name: project.name,
            teams: project.teams
          })),
          nextSteps: ['Run `orca linear project list --query <name> --json` and retry by id.']
        }
      )
    }
    if (nameMatches.length > 0) {
      await this.assertLinearProjectIncludesTeam(
        nameMatches[0],
        team.id,
        team.workspaceId,
        trimmed,
        signal
      )
    }
    throw linearError('linear_invalid_project', `No Linear project exactly matched "${trimmed}".`, {
      projects: searchCandidates.map((project) => ({
        id: project.id,
        name: project.name,
        teams: project.teams
      })),
      nextSteps: ['Run `orca linear project list --query <name> --json` and retry by id.']
    })
  }

  public async readLinearProjectByIdForCreate(
    id: string,
    workspaceId: string,
    signal?: AbortSignal
  ): Promise<LinearProjectSummary | null> {
    signal?.throwIfAborted()
    try {
      return await getLinearProject(id, workspaceId, true, signal)
    } catch (error) {
      throw this.mapLinearReadFailure(error)
    }
  }

  public async readLinearProjectsForCreate(
    query: string,
    workspaceId: string,
    signal?: AbortSignal
  ): Promise<LinearProjectSummary[]> {
    signal?.throwIfAborted()
    try {
      return (
        await listLinearProjects(query, LINEAR_SEARCH_MAX_LIMIT, workspaceId, true, { signal })
      ).items
    } catch (error) {
      throw this.mapLinearReadFailure(error)
    }
  }

  public async readLinearProjectsByExactNameForCreate(
    name: string,
    workspaceId: string,
    signal?: AbortSignal
  ): Promise<LinearProjectSummary[]> {
    signal?.throwIfAborted()
    try {
      return await listLinearProjectsByExactName(name, workspaceId, true, signal)
    } catch (error) {
      throw this.mapLinearReadFailure(error)
    }
  }

  public async assertLinearProjectIncludesTeam(
    project: LinearProjectSummary,
    teamId: string,
    workspaceId: string,
    input: string,
    signal?: AbortSignal
  ): Promise<void> {
    signal?.throwIfAborted()
    if (this.linearProjectIncludesTeam(project, teamId)) {
      return
    }
    let teams: NonNullable<LinearProjectSummary['teams']> = []
    try {
      // Summary team lists are capped; page membership before refusing cross-team creates.
      teams = await listLinearProjectTeams(project.id, workspaceId, true, signal)
    } catch (error) {
      throw this.mapLinearReadFailure(error)
    }
    if (teams.some((team) => team.id === teamId)) {
      return
    }
    throw linearError(
      'linear_invalid_project',
      `Linear project "${input}" is not available to the target team.`,
      {
        project: { id: project.id, name: project.name, teams },
        nextSteps: ['Choose a project that includes the create target team, then retry by id.']
      }
    )
  }

  public async filterLinearProjectsForTeam(
    projects: LinearProjectSummary[],
    teamId: string,
    workspaceId: string,
    signal?: AbortSignal
  ): Promise<LinearProjectSummary[]> {
    signal?.throwIfAborted()
    const compatible: LinearProjectSummary[] = []
    for (const project of projects) {
      if (this.linearProjectIncludesTeam(project, teamId)) {
        compatible.push(project)
        continue
      }
      try {
        const teams = await listLinearProjectTeams(project.id, workspaceId, true, signal)
        if (teams.some((team) => team.id === teamId)) {
          compatible.push({ ...project, teams })
        }
      } catch (error) {
        throw this.mapLinearReadFailure(error)
      }
    }
    return compatible
  }

  public linearProjectIncludesTeam(project: LinearProjectSummary, teamId: string): boolean {
    return project.teams?.some((team) => team.id === teamId) === true
  }

  public async getLinearViewerForWrite(
    workspaceId: string,
    signal?: AbortSignal
  ): Promise<{ id: string; displayName?: string | null; avatarUrl?: string | null }> {
    signal?.throwIfAborted()
    try {
      return await getLinearViewerForWorkspaceOrThrow(workspaceId, signal)
    } catch (error) {
      throw this.mapLinearReadFailure(error)
    }
  }
}
