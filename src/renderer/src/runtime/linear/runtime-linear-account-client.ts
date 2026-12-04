import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import { captureRuntimeEnvironmentRequestRevision } from '../rpc/environment-revisions/runtime-environment-revision'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LinearConnectionStatus } from '../../../../shared/linear/workspace-types'
import type { LinearConnectResult } from './runtime-linear-client'

// Linear access on a host named by the caller (the Settings Host menu), never the focused default.

/** The pairing the card's host was checked under; a write is not sent to a host re-paired since. */
export type LinearHostWritePin = { expectedEnvironmentPairingRevision: number | undefined }

export function linearHostWritePin(environmentId: string): LinearHostWritePin {
  return {
    expectedEnvironmentPairingRevision: captureRuntimeEnvironmentRequestRevision(environmentId)
  }
}

/** `leaving` withdraws a read not yet sent; one already sent still completes. */
export async function linearStatusOfHost(
  target: RuntimeClientTarget,
  leaving: AbortSignal
): Promise<LinearConnectionStatus> {
  return target.kind === 'environment'
    ? callRuntimeRpc<LinearConnectionStatus>(target, 'linear.status', undefined, {
        timeoutMs: 15_000,
        admissionSignal: leaving
      })
    : window.api.linear.status()
}

export async function linearConnectForTarget(
  target: RuntimeClientTarget,
  apiKey: string,
  pin?: LinearHostWritePin
): Promise<LinearConnectResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<LinearConnectResult>(
        target,
        'linear.connect',
        { apiKey },
        { timeoutMs: 30_000, ...pin }
      )
    : window.api.linear.connect({ apiKey })
}

export async function linearTestConnectionForTarget(
  target: RuntimeClientTarget,
  workspaceId: string,
  pin?: LinearHostWritePin
): Promise<LinearConnectResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<LinearConnectResult>(
        target,
        'linear.testConnection',
        { workspaceId },
        { timeoutMs: 30_000, ...pin }
      )
    : window.api.linear.testConnection({ workspaceId })
}

export async function linearDisconnectForTarget(
  target: RuntimeClientTarget,
  workspaceId: string,
  pin?: LinearHostWritePin
): Promise<void> {
  if (target.kind === 'environment') {
    await callRuntimeRpc<{ ok: true }>(
      target,
      'linear.disconnect',
      { workspaceId },
      { timeoutMs: 15_000, ...pin }
    )
    return
  }
  await window.api.linear.disconnect({ workspaceId })
}
