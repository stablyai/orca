import type { LinearTeamHandle } from '../requests/linear-sdk'
import type {
  LinearLabel,
  LinearMember,
  LinearTeam,
  LinearWorkflowState,
  LinearWorkspaceError,
  LinearWorkspaceSelection
} from '#shared/linear/workspace-types'
import { errorMessage } from '#shared/errors/error-message'
import { LINEAR_AUTHENTICATION_ERROR } from '#shared/secure-storage/integration-credential-errors'
import { acquire, release } from '../requests/linear-request-concurrency'
import {
  getClients,
  isAuthError,
  type LinearClientForWorkspace
} from '../accounts/linear-account-client'
import { getCredentialError } from '../accounts/linear-token-store'
import {
  fetchAllTeamLabels,
  fetchAllTeamMembers,
  fetchAllTeamsForWorkspace,
  fetchAllTeamStates
} from './linear-team-pages'

// Every client reads teams in one order, whatever language the serving host's OS uses; the default
// locale would reorder Turkish-i and Swedish-vowel names (ırak vs iraq) from one host to the next.
const teamNameCollator = new Intl.Collator('en')

const byTeamName = (a: LinearTeam, b: LinearTeam): number =>
  teamNameCollator.compare(a.name, b.name)

export async function listTeams(
  workspaceId?: LinearWorkspaceSelection | null
): Promise<LinearTeam[]> {
  const entries = await getClients(workspaceId)
  if (entries.length === 0) {
    return []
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
  return results.flat().sort(byTeamName)
}

/** Reads again with the saved login that takes over when Linear refuses the workspace's API key. */
async function fetchTeamsPastRefusedKey(
  entry: LinearClientForWorkspace,
  signal?: AbortSignal
): Promise<LinearTeam[]> {
  try {
    return await fetchAllTeamsForWorkspace(entry, signal)
  } catch (error) {
    const [next] =
      isAuthError(error) && 'apiKey' in entry.credential
        ? await getClients(entry.workspace.id, signal)
        : []
    if (!next || 'apiKey' in next.credential) {
      throw error
    }
    return fetchAllTeamsForWorkspace(next, signal)
  }
}

/**
 * An 'all' read skips workspaces already known to be refused; `authError` is their first refusal.
 * A new refusal fails it, so a team key cannot silently match another workspace.
 */
export async function listTeamsOrThrow(
  workspaceId?: LinearWorkspaceSelection | null,
  signal?: AbortSignal
): Promise<{ teams: LinearTeam[]; authError?: unknown }> {
  const entries = await getClients(workspaceId, signal)
  let authError: unknown
  const results = await Promise.all(
    entries.map(async (entry) => {
      const knownRefused =
        workspaceId === 'all' &&
        (await getCredentialError(entry.workspace.id)) === LINEAR_AUTHENTICATION_ERROR
      await acquire(signal)
      try {
        return await fetchTeamsPastRefusedKey(entry, signal)
      } catch (error) {
        if (!knownRefused || !isAuthError(error)) {
          throw error
        }
        authError ??= error
        return []
      } finally {
        release()
      }
    })
  )
  return { teams: results.flat().sort(byTeamName), authError }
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
    teams: results.flatMap((result) => result.teams).sort(byTeamName),
    errors: results.flatMap((result) => (result.error ? [result.error] : []))
  }
}

async function readTeamResource<T>(
  teamId: string,
  workspaceId: string | null | undefined,
  fetchAll: (team: LinearTeamHandle, signal?: AbortSignal) => Promise<T[]>,
  failureMessage?: string,
  signal?: AbortSignal
): Promise<T[]> {
  const entry = (await getClients(workspaceId, signal))[0]
  if (!entry) {
    return []
  }

  await acquire(signal)
  try {
    signal?.throwIfAborted()
    const team = await entry.client.team(teamId)
    signal?.throwIfAborted()
    return await fetchAll(team, signal)
  } catch (error) {
    if (isAuthError(error) || !failureMessage) {
      throw error
    }
    console.warn(`[linear] ${failureMessage}:`, error)
    throw new Error(failureMessage, { cause: error })
  } finally {
    release()
  }
}

export async function getTeamStates(
  teamId: string,
  workspaceId?: string | null
): Promise<LinearWorkflowState[]> {
  return readTeamResource(teamId, workspaceId, fetchAllTeamStates, 'Failed to load states')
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
  return readTeamResource(teamId, workspaceId, fetchAllTeamLabels, 'Failed to load labels')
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
  return readTeamResource(teamId, workspaceId, fetchAllTeamMembers, 'Failed to load members')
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
  } finally {
    release()
  }
}
