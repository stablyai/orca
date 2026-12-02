import type { LinearErrorCode } from '../../../../shared/linear/agent-access'
import type { LinearWorkspaceCandidate } from '../../../../shared/linear/agent-result-types'
import type { LinearWorkspace } from '../../../../shared/linear/workspace-types'
import {
  getClients,
  getStatus,
  type LinearClientForWorkspace
} from '../../accounts/linear-account-client'
import { LinearAgentAccessError, toLinearAccessError } from './linear-access-errors'

import { unknownWorkspace } from './workspace-selector-resolution'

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

export async function getExplicitClientEntries(
  workspaceId?: string,
  signal?: AbortSignal
): Promise<{
  entries: LinearClientForWorkspace[]
  failures: WorkspaceReadFailure[]
}> {
  try {
    return { entries: await getClients(workspaceId, signal), failures: [] }
  } catch (error) {
    if (error instanceof LinearAgentAccessError) {
      throw error
    }
    throw toLinearAccessError(error)
  }
}

export async function throwIfExplicitWorkspaceHasConnectedAlternatives(
  workspaceId?: (string & {}) | 'all'
): Promise<void> {
  if (!workspaceId || workspaceId === 'all') {
    return
  }
  try {
    if ((await getClients('all')).length > 0) {
      throw unknownWorkspace(workspaceId)
    }
  } catch (error) {
    if (error instanceof LinearAgentAccessError && error.code === 'linear_invalid_workspace') {
      throw error
    }
  }
}
