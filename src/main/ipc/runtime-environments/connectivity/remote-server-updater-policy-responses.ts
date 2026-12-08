import type { RemoteServerUpdaterSnapshot } from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { updaterFailureText } from '../../../../shared/updater/updater-failure-copy'
import type { UpdateStatus } from '../../../../shared/updater/update-status-types'
import { formatRemoteServerPlatform } from '../../../updater/releases/remote-server-release-policy'

export type RemoteServerUpdaterPolicyMethod =
  | 'updater.check'
  | 'updater.download'
  | 'updater.install'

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

// No published build for this host is a platform limit, not a team policy hold.
export const unsupportedPlatform = (method: string, status: RuntimeStatus) =>
  fail(
    method,
    'remote_update_manual_required',
    updaterFailureText('releaseUnavailableForPlatform', {
      platform: formatRemoteServerPlatform(status)
    }),
    status.runtimeId
  )
