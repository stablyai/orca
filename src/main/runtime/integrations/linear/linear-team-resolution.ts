import { linearError } from '../../../linear/issues/context/linear-access-errors'
import { requireConnectedWorkspaces } from '../../../linear/issues/context/linear-connected-workspaces'
import { getStatus as getLinearStatus } from '../../../linear/accounts/linear-account-client'
import type { LinearAgentWriteTarget } from './linear-agent-write-target'
import { listTeamsOrThrow as listLinearTeamsOrThrow } from '../../../linear/teams/linear-team-queries'
import { mapLinearReadFailure } from './linear-read-failure'

export async function resolveLinearTeamInput(
  teamInput: string,
  workspaceId?: (string & {}) | 'all',
  signal?: AbortSignal
): Promise<{
  id: string
  key: string
  name: string
  workspaceId: string
  workspaceName?: string
}> {
  signal?.throwIfAborted()
  await validateLinearCreateWorkspaceScope(workspaceId === 'all' ? undefined : workspaceId)
  let teams: Awaited<ReturnType<typeof listLinearTeamsOrThrow>>
  try {
    teams = await listLinearTeamsOrThrow(workspaceId ?? 'all', signal)
  } catch (error) {
    throw mapLinearReadFailure(error)
  }
  const normalized = teamInput.toLowerCase()
  const idMatches = teams.filter((team) => team.id.toLowerCase() === normalized)
  const matches =
    idMatches.length > 0 ? idMatches : teams.filter((team) => team.key.toLowerCase() === normalized)
  if (matches.length === 1 && matches[0].workspaceId) {
    return {
      id: matches[0].id,
      key: matches[0].key,
      name: matches[0].name,
      workspaceId: matches[0].workspaceId,
      workspaceName: matches[0].workspaceName
    }
  }
  if (matches.length > 1) {
    throw linearError(
      'linear_workspace_ambiguous',
      `Team ${teamInput} exists in multiple workspaces.`,
      {
        candidates: matches.map((team) => ({
          workspaceId: team.workspaceId,
          workspaceName: team.workspaceName,
          teamId: team.id,
          teamKey: team.key
        }))
      }
    )
  }
  throw linearError('linear_team_required', `No connected Linear team matched ${teamInput}.`)
}

export async function resolveLinearCreateTeam(
  teamInput: string | undefined,
  workspaceId: string | undefined,
  parent: LinearAgentWriteTarget | null,
  signal?: AbortSignal
): Promise<{ id: string; key: string; name: string; workspaceId: string }> {
  signal?.throwIfAborted()
  if (!teamInput && parent?.issue.team?.id && parent.issue.team.key && parent.issue.team.name) {
    return {
      id: parent.issue.team.id,
      key: parent.issue.team.key,
      name: parent.issue.team.name,
      workspaceId: parent.workspaceId
    }
  }
  if (!teamInput) {
    throw linearError('linear_team_required', 'Pass --team or create under a parent issue.', {
      nextSteps: ['Run `orca linear create --team <key> ...` or use --parent-current.']
    })
  }

  const scope = parent?.workspaceId ?? workspaceId
  await validateLinearCreateWorkspaceScope(scope)
  let teams: Awaited<ReturnType<typeof listLinearTeamsOrThrow>>
  try {
    teams = await listLinearTeamsOrThrow(scope ?? 'all', signal)
  } catch (error) {
    throw mapLinearReadFailure(error)
  }
  if (teams.length === 0) {
    await requireConnectedWorkspaces()
  }
  const matches = teams.filter(
    (team) =>
      team.id.toLowerCase() === teamInput.toLowerCase() ||
      team.key.toLowerCase() === teamInput.toLowerCase()
  )
  if (matches.length === 1 && matches[0].workspaceId) {
    return {
      id: matches[0].id,
      key: matches[0].key,
      name: matches[0].name,
      workspaceId: matches[0].workspaceId
    }
  }
  if (matches.length > 1) {
    throw linearError(
      'linear_workspace_ambiguous',
      `Team ${teamInput} exists in multiple workspaces.`,
      {
        candidates: matches.map((team) => ({
          workspaceId: team.workspaceId,
          workspaceName: team.workspaceName,
          teamKey: team.key
        }))
      }
    )
  }
  if (parent) {
    let globalTeams: Awaited<ReturnType<typeof listLinearTeamsOrThrow>>
    try {
      globalTeams = await listLinearTeamsOrThrow('all', signal)
    } catch (error) {
      throw mapLinearReadFailure(error)
    }
    const globalMatch = globalTeams.find(
      (team) =>
        team.id.toLowerCase() === teamInput.toLowerCase() ||
        team.key.toLowerCase() === teamInput.toLowerCase()
    )
    if (globalMatch) {
      throw linearError(
        'linear_invalid_workspace',
        `Team ${teamInput} is not in the parent issue workspace.`
      )
    }
  }
  throw linearError('linear_team_required', `No connected Linear team matched ${teamInput}.`)
}

async function validateLinearCreateWorkspaceScope(workspaceId: string | undefined): Promise<void> {
  if (!workspaceId) {
    return
  }
  const workspaces = (await getLinearStatus()).workspaces ?? []
  if (workspaces.length > 0 && !workspaces.some((workspace) => workspace.id === workspaceId)) {
    throw linearError(
      'linear_invalid_workspace',
      `No connected Linear workspace matched ${workspaceId}.`
    )
  }
}
