import type { LinearClient, Team } from '@linear/sdk'
import type {
  LinearLabel,
  LinearMember,
  LinearTeam,
  LinearWorkflowState,
  LinearWorkspaceError,
  LinearWorkspaceSelection
} from '../../../shared/linear/workspace-types'
import { acquire, release } from '../requests/linear-request-concurrency'
import { clearToken } from '../accounts/linear-token-store'
import { getClients, isAuthError } from '../accounts/linear-account-client'
import { findLinearRateLimitError, type LinearRateLimitError } from '../requests/linear-rate-limit'
import {
  fetchAllTeamLabels,
  fetchAllTeamMembers,
  fetchAllTeamsForWorkspace,
  fetchAllTeamStates
} from './linear-team-pages'

export async function listTeams(
  workspaceId?: LinearWorkspaceSelection | null
): Promise<LinearTeam[]> {
  const entries = await getClients(workspaceId)
  if (entries.length === 0) {
    return []
  }

  let completed = false
  let rateLimit: LinearRateLimitError | undefined
  const results = await Promise.all(
    entries.map(async (entry) => {
      await acquire()
      try {
        const teams = await fetchAllTeamsForWorkspace(entry)
        completed = true
        return teams
      } catch (error) {
        const throttle = findLinearRateLimitError(error)
        if (throttle) {
          if (workspaceId !== 'all') {
            throw throttle
          }
          rateLimit ??= throttle
        } else if (isAuthError(error)) {
          await clearToken(entry.workspace.id)
          if (workspaceId !== 'all') {
            throw error
          }
        } else {
          console.warn('[linear] listTeams failed:', error)
        }
        return []
      } finally {
        release()
      }
    })
  )
  if (!completed && rateLimit) {
    throw rateLimit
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
            type: isAuthError(error)
              ? 'auth'
              : findLinearRateLimitError(error)
                ? 'rate_limited'
                : 'unknown',
            message: error instanceof Error ? error.message : String(error)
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
  fetchAll: (client: LinearClient, teamId: string, signal?: AbortSignal) => Promise<T[]>,
  fallbackWarning?: string,
  signal?: AbortSignal
): Promise<T[]> {
  const entry = (await getClients(workspaceId, signal))[0]
  if (!entry) {
    return []
  }

  await acquire(signal)
  try {
    signal?.throwIfAborted()
    return await fetchAll(entry.client, teamId, signal)
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry.workspace.id)
      throw error
    }
    if (!fallbackWarning || findLinearRateLimitError(error)) {
      throw error
    }
    console.warn(`[linear] ${fallbackWarning} failed:`, error)
    return []
  } finally {
    release()
  }
}

function withTeam<T>(fetchAll: (team: Team, signal?: AbortSignal) => Promise<T[]>) {
  return async (client: LinearClient, teamId: string, signal?: AbortSignal): Promise<T[]> => {
    const team = await client.team(teamId)
    signal?.throwIfAborted()
    return fetchAll(team, signal)
  }
}

const fetchTeamLabels = withTeam(fetchAllTeamLabels)
const fetchTeamMembers = withTeam(fetchAllTeamMembers)

export async function getTeamStates(
  teamId: string,
  workspaceId?: string | null
): Promise<LinearWorkflowState[]> {
  return readTeamResource(teamId, workspaceId, fetchAllTeamStates, 'getTeamStates')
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
  return readTeamResource(teamId, workspaceId, fetchTeamLabels, 'getTeamLabels')
}

export async function getTeamLabelsOrThrow(
  teamId: string,
  workspaceId?: string | null,
  signal?: AbortSignal
): Promise<LinearLabel[]> {
  return readTeamResource(teamId, workspaceId, fetchTeamLabels, undefined, signal)
}

export async function getTeamMembers(
  teamId: string,
  workspaceId?: string | null
): Promise<LinearMember[]> {
  return readTeamResource(teamId, workspaceId, fetchTeamMembers, 'getTeamMembers')
}

export async function getTeamMembersOrThrow(
  teamId: string,
  workspaceId?: string | null,
  signal?: AbortSignal
): Promise<LinearMember[]> {
  return readTeamResource(teamId, workspaceId, fetchTeamMembers, undefined, signal)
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
