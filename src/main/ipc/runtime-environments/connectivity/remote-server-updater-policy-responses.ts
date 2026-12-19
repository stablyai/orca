import type { RemoteServerUpdaterSnapshot } from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { updaterFailureText } from '../../../../shared/updater/updater-failure-copy'
import type { UpdateStatus } from '../../../../shared/updater/update-status-types'

export type RemoteServerUpdaterPolicyDecision =
  | { kind: 'forward'; params: unknown; validatedRuntimeId?: string }
  | { kind: 'respond'; response: RuntimeRpcResponse<unknown> }

export const fail = (
  method: string,
  code: string,
  message: string,
  runtimeId: string | null
): RemoteServerUpdaterPolicyDecision => ({
  kind: 'respond',
  response: { id: method, ok: false, error: { code, message }, _meta: { runtimeId } }
})

export const blockedByPolicy = (method: string, runtimeId: string | null) =>
  fail(method, 'remote_update_policy_blocked', updaterFailureText('teamUpdatePolicy'), runtimeId)

export const requestedVersionUnavailable = (method: string, runtimeId: string | null) =>
  fail(
    method,
    'remote_update_requested_version_unavailable',
    'The requested Quibo version is not available for this server.',
    runtimeId
  )

export const carriesTargetTag = (params: unknown): boolean =>
  typeof params === 'object' &&
  params !== null &&
  'targetTag' in params &&
  params.targetTag !== undefined

export const cancelled = (method: string, runtimeId: string | null) =>
  fail(method, 'remote_runtime_unavailable', 'The update request was cancelled.', runtimeId)

export const snap = (
  method: string,
  status: RuntimeStatus,
  updaterStatus: UpdateStatus
): RemoteServerUpdaterPolicyDecision => ({
  kind: 'respond',
  response: {
    id: method,
    ok: true,
    result: {
      appVersion: status.appVersion?.trim() ?? '',
      runtimeId: status.runtimeId,
      support: status.remoteUpdateSupport ?? {
        installMode: 'interactive',
        automatic: true,
        reason: 'available'
      },
      status: updaterStatus
    } satisfies RemoteServerUpdaterSnapshot,
    _meta: { runtimeId: status.runtimeId }
  }
})
