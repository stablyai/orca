import type { LinearTeamHandle } from '../requests/linear-sdk'
import type {
  LinearLabel,
  LinearMember,
  LinearTeam,
  LinearWorkflowState,
  LinearWorkspaceError,
  LinearWorkspaceSelection
} from '../../../shared/linear/workspace-types'
import { errorMessage } from '../../../shared/errors/error-message'
import { acquire, release } from '../requests/linear-request-concurrency'
import { clearToken } from '../accounts/linear-token-store'
import { getClients, isAuthError } from '../accounts/linear-account-client'
import { getChosenClients } from '../accounts/linear-connection-choice'
import type { ClaudeLinearScope } from '../claude-mcp/claude-linear-source'
import {
  getClaudeLinearTeamLabels,
  getClaudeLinearTeamMembers,
  getClaudeLinearTeamStates,
  listClaudeLinearTeams
} from '../claude-mcp/claude-linear-browse'
import {
  fetchAllTeamLabels,
  fetchAllTeamMembers,
  fetchAllTeamsForWorkspace,
  fetchAllTeamStates
} from './linear-team-pages'

export async function listTeams(
  workspaceId?: LinearWorkspaceSelection | null
): Promise<LinearTeam[]> {
  const entries = await getChosenClients(workspaceId)
  if (entries.length === 0) {
    return listClaudeLinearTeams({ workspaceId })
  }

  let completed = false
  let firstFailure: unknown
  const results = await Promise.all(
    entries.map(async (entry) => {
      await acquire()
      try {
        const teams = await fetchAllTeamsForWorkspace(entry)
        completed = true
        return teams
      } catch (error) {
        if (isAuthError(error)) {
          await clearToken(entry.workspace.id)
          if (workspaceId !== 'all') {
            throw error
          }
        } else {
          console.warn('[linear] listTeams failed:', error)
          firstFailure ??= error
        }
        return []
      } finally {
        release()
      }
    })
  )
  if (!completed && firstFailure) {
    throw firstFailure
  }
  return results.flat().sort((a, b) => a.name.localeCompare(b.name))
}

export async function listTeamsOrThrow(
  workspaceId?: LinearWorkspaceSelection | null,
  signal?: AbortSignal
): Promise<LinearTeam[]> {
  const entries = await getClients(workspaceId, signal)
  if (entries.length === 0) {
    return []
  }

  const results = await Promise.all(
    entries.map(async (entry) => {
      await acquire(signal)
      try {
        return await fetchAllTeamsForWorkspace(entry, signal)
      } catch (error) {
        if (isAuthError(error)) {
          await clearToken(entry.workspace.id)
        }
        throw error
      } finally {
        release()
      }
    })
  )
  return results.flat().sort((a, b) => a.name.localeCompare(b.name))
}

export async function listTeamsForAgent(
  workspaceId?: LinearWorkspaceSelection | null
): Promise<{ teams: LinearTeam[]; errors: LinearWorkspaceError[] }> {
  const entries = await getClients(workspaceId)
  if (entries.length === 0) {
    return { teams: [], errors: [] }
  }

  const results = await Promise.all(
    entries.map(async (entry) => {
      await acquire()
      try {
        return { teams: await fetchAllTeamsForWorkspace(entry), error: null }
      } catch (error) {
        if (isAuthError(error)) {
          await clearToken(entry.workspace.id)
        }
        return {
          teams: [],
          error: {
            workspaceId: entry.workspace.id,
            workspaceName: entry.workspace.organizationName,
            type: isAuthError(error) ? 'auth' : 'unknown',
            message: errorMessage(error)
          } satisfies LinearWorkspaceError
        }
      } finally {
        release()
      }
    })
  )
  return {
    teams: results.flatMap((result) => result.teams).sort((a, b) => a.name.localeCompare(b.name)),
    errors: results.flatMap((result) => (result.error ? [result.error] : []))
  }
}

async function readTeamResource<T>(
  teamId: string,
  workspaceId: string | null | undefined,
  fetchAll: (team: LinearTeamHandle, signal?: AbortSignal) => Promise<T[]>,
  fallbackWarning?: string,
  signal?: AbortSignal,
  viaClaude?: (scope: ClaudeLinearScope, teamId: string) => Promise<T[]>
): Promise<T[]> {
  const entry = (await (viaClaude ? getChosenClients : getClients)(workspaceId, signal))[0]
  if (!entry) {
    return viaClaude ? viaClaude({ workspaceId, signal }, teamId) : []
  }

  await acquire(signal)
  try {
    signal?.throwIfAborted()
    const team = await entry.client.team(teamId)
    signal?.throwIfAborted()
    return await fetchAll(team, signal)
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry.workspace.id)
      throw error
    }
    if (!fallbackWarning) {
      throw error
    }
    console.warn(`[linear] ${fallbackWarning} failed:`, error)
    return []
  } finally {
    release()
  }
}

export async function getTeamStates(
  teamId: string,
  workspaceId?: string | null
): Promise<LinearWorkflowState[]> {
  return readTeamResource(
    teamId,
    workspaceId,
    fetchAllTeamStates,
    'getTeamStates',
    undefined,
    getClaudeLinearTeamStates
  )
}

export async function getTeamStatesOrThrow(
  teamId: string,
  workspaceId?: string | null,
  signal?: AbortSignal
): Promise<LinearWorkflowState[]> {
  return readTeamResource(teamId, workspaceId, fetchAllTeamStates, undefined, signal)
}

export async function getTeamLabels(
  teamId: string,
  workspaceId?: string | null
): Promise<LinearLabel[]> {
  return readTeamResource(
    teamId,
    workspaceId,
    fetchAllTeamLabels,
    'getTeamLabels',
    undefined,
    getClaudeLinearTeamLabels
  )
}

export async function getTeamLabelsOrThrow(
  teamId: string,
  workspaceId?: string | null,
  signal?: AbortSignal
): Promise<LinearLabel[]> {
  return readTeamResource(teamId, workspaceId, fetchAllTeamLabels, undefined, signal)
}

export async function getTeamMembers(
  teamId: string,
  workspaceId?: string | null
): Promise<LinearMember[]> {
  return readTeamResource(
    teamId,
    workspaceId,
    fetchAllTeamMembers,
    'getTeamMembers',
    undefined,
    getClaudeLinearTeamMembers
  )
}

export async function getTeamMembersOrThrow(
  teamId: string,
  workspaceId?: string | null,
  signal?: AbortSignal
): Promise<LinearMember[]> {
  return readTeamResource(teamId, workspaceId, fetchAllTeamMembers, undefined, signal)
}

export async function getViewerForWorkspaceOrThrow(
  workspaceId: string,
  signal?: AbortSignal
): Promise<{ id: string; displayName?: string | null; avatarUrl?: string | null }> {
  const entry = (await getClients(workspaceId, signal))[0]
  if (!entry) {
    throw new Error('Not connected to Linear')
  }

  await acquire(signal)
  try {
    signal?.throwIfAborted()
    const viewer = await entry.client.viewer
    return {
      id: viewer.id,
      displayName: viewer.displayName,
      avatarUrl: viewer.avatarUrl ?? undefined
    }
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry.workspace.id)
    }
    throw error
  } finally {
    release()
  }
}
