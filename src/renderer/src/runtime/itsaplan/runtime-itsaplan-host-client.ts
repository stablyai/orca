import type { ItsaplanApi } from '../../../../preload/api/work-items/itsaplan-api'
import type { ItsaplanConnectionStatus } from '../../../../shared/itsaplan/itsaplan-types'
import { abortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import {
  getRuntimeEnvironmentRevision,
  type IntegrationHostWritePin
} from '../rpc/environment-revisions/runtime-environment-revision'

export type ItsaplanConnectArgs = Parameters<ItsaplanApi['connect']>[0]
export type ItsaplanConnectResult = Awaited<ReturnType<ItsaplanApi['connect']>>

/** It's a Plan access on one host, read under the pairing it was asked on. */
export async function itsaplanStatusForTarget(
  target: RuntimeClientTarget,
  leaving?: AbortSignal
): Promise<ItsaplanConnectionStatus> {
  if (leaving?.aborted) {
    throw abortSignalReason(leaving)
  }
  return target.kind === 'environment'
    ? callRuntimeRpc<ItsaplanConnectionStatus>(target, 'itsaplan.status', undefined, {
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: getRuntimeEnvironmentRevision(target.environmentId),
        ...(leaving ? { admissionSignal: leaving } : {})
      })
    : window.api.itsaplan.status()
}

// A pinned change fails rather than reach a server re-paired under the same id.
export function itsaplanConnectForTarget(
  target: RuntimeClientTarget,
  args: ItsaplanConnectArgs,
  pin?: IntegrationHostWritePin
): Promise<ItsaplanConnectResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<ItsaplanConnectResult>(target, 'itsaplan.connect', args, {
        timeoutMs: 30_000,
        ...pin
      })
    : window.api.itsaplan.connect(args)
}

export function itsaplanTestConnectionForTarget(
  target: RuntimeClientTarget,
  _arg: undefined,
  pin?: IntegrationHostWritePin
): Promise<ItsaplanConnectResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<ItsaplanConnectResult>(target, 'itsaplan.testConnection', undefined, {
        timeoutMs: 30_000,
        ...pin
      })
    : window.api.itsaplan.testConnection()
}

export async function itsaplanDisconnectForTarget(
  target: RuntimeClientTarget,
  _arg: undefined,
  pin?: IntegrationHostWritePin
): Promise<void> {
  await (target.kind === 'environment'
    ? callRuntimeRpc(target, 'itsaplan.disconnect', undefined, { timeoutMs: 15_000, ...pin })
    : window.api.itsaplan.disconnect())
}
