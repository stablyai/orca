import type { PluginViewReply } from '../../../../../shared/plugins/view/plugin-view-protocol'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  OwnershipSelectResult,
  WorkspaceActivationFailureReason
} from '../../../../../shared/window-ownership/workspace-activation-result'
import {
  isCurrentTabWindowWorkspace,
  isWorkspaceOwnedByThisWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'

const fail = (requestId: string, code: string, message: string): PluginViewReply => ({
  requestId,
  ok: false,
  code,
  message
})

const routeFailure = (reason: unknown): WorkspaceActivationFailureReason | undefined =>
  reason === 'path-blocked' ||
  reason === 'workspace-missing' ||
  reason === 'owned-by-other-window' ||
  reason === 'unavailable'
    ? reason
    : undefined

export async function routeWorkspaceSelection(
  workspaceId: string,
  hostId: ExecutionHostId
): Promise<OwnershipSelectResult> {
  const select = typeof window !== 'undefined' ? window.api?.ownership?.select : undefined
  if (!select) {
    return { ok: false }
  }
  try {
    const result = await select(workspaceRefForRenderer(workspaceId, hostId), { focus: true })
    if (result?.ok === true) {
      return { ok: true }
    }
    const reason = routeFailure(result?.reason)
    return { ok: false, ...(reason ? { reason } : {}) }
  } catch {
    return { ok: false }
  }
}

export async function routeOwnedElsewhere(
  workspaceId: string,
  hostId: ExecutionHostId
): Promise<OwnershipSelectResult | null> {
  if (
    isCurrentTabWindowWorkspace(workspaceId, hostId) ||
    isWorkspaceOwnedByThisWindow(workspaceId, hostId)
  ) {
    return null
  }
  return routeWorkspaceSelection(workspaceId, hostId)
}

export function routedWorkspaceReply(
  requestId: string,
  workspaceId: string,
  hostId: ExecutionHostId,
  result: OwnershipSelectResult
): PluginViewReply {
  if (result.ok) {
    return { requestId, ok: true }
  }
  if (result.reason === 'path-blocked') {
    return fail(requestId, 'action_failed', `Orca cannot open that workspace's path.`)
  }
  if (result.reason === 'workspace-missing') {
    return fail(requestId, 'workspace_not_found', `No workspace ${workspaceId} is on ${hostId}.`)
  }
  return fail(
    requestId,
    'action_failed',
    `Orca could not route workspace ${workspaceId} to its window.`
  )
}
