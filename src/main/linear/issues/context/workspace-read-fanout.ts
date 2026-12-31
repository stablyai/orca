import type { LinearErrorCode } from '#shared/linear/agent-access'
import type { LinearWorkspaceCandidate } from '#shared/linear/agent-result-types'
import type { LinearWorkspace } from '#shared/linear/workspace-types'
import {
  getClients,
  getStatus,
  type LinearClientForWorkspace
} from '../../accounts/linear-account-client'
import { toLinearAccessError, type LinearAgentAccessError } from './linear-access-errors'
import { linearNotConnectedError } from './linear-not-connected-error'

export type WorkspaceReadFailure = {
  workspace: LinearWorkspaceCandidate
  code: LinearErrorCode
  message: string
  error: LinearAgentAccessError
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
      } else {
        failures.push(workspaceFailure(workspace, linearNotConnectedError()))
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
