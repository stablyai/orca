import type { LinearErrorCode } from '../../../../shared/linear/agent-access'
import type { LinearWorkspaceCandidate } from '../../../../shared/linear/agent-result-types'
import type { LinearWorkspace } from '../../../../shared/linear/workspace-types'
import {
  getClients,
  getStatus,
  isAuthError,
  type LinearClientForWorkspace
} from '../../accounts/linear-account-client'
import { clearToken } from '../../accounts/linear-token-store'
import { acquire, release } from '../../requests/linear-request-concurrency'
import {
  linearError,
  toLinearAccessError,
  type LinearAgentAccessError
} from './linear-access-errors'

export type WorkspaceReadFailure = {
  workspace: LinearWorkspaceCandidate
  code: LinearErrorCode
  message: string
  error: LinearAgentAccessError
}

export async function withLinearRead<T>(
  entry: LinearClientForWorkspace,
  read: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  await acquire(signal)
  try {
    signal?.throwIfAborted()
    return await read()
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry.workspace.id)
      throw linearError('linear_auth_expired', 'Linear authentication expired.', {
        nextSteps: ['Reconnect Linear from Orca settings.']
      })
    }
    throw toLinearAccessError(error)
  } finally {
    release()
  }
}

export async function getFanoutClientEntries(signal?: AbortSignal): Promise<{
  entries: LinearClientForWorkspace[]
  failures: WorkspaceReadFailure[]
}> {
  const workspaces = (await getStatus()).workspaces ?? []
  if (workspaces.length === 0) {
    return { entries: await getClients('all', signal), failures: [] }
  }

  const entries: LinearClientForWorkspace[] = []
  const failures: WorkspaceReadFailure[] = []
  for (const workspace of workspaces) {
    try {
      const entry = (await getClients(workspace.id, signal))[0]
      if (entry) {
        entries.push(entry)
      }
    } catch (error) {
      const failure = workspaceFailure(workspace, toLinearAccessError(error))
      failures.push(failure)
      console.warn('[linear] agent workspace credential read failed:', error)
    }
  }
  return { entries, failures }
}

export function workspaceFailure(
  workspace: LinearWorkspace,
  error: LinearAgentAccessError
): WorkspaceReadFailure {
  return {
    workspace: {
      id: workspace.id,
      name: workspace.organizationName
    },
    code: error.code,
    message: error.message,
    error
  }
}
