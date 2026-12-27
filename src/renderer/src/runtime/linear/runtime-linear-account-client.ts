import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import type { IntegrationHostWritePin } from '../rpc/environment-revisions/runtime-environment-revision'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LinearConnectionChoice } from '#shared/linear/connection-choice'
import type { LinearConnectionStatus } from '../../../../shared/linear/workspace-types'
import type { LinearConnectResult } from '../../../../shared/rpc-contract/linear/linear-rpc-results'

// Linear access on a host named by the caller (the Settings Host menu), never the focused default.

/** `leaving` withdraws a read not yet sent; one already sent still completes. */
export async function linearStatusOfHost(
  target: RuntimeClientTarget,
  leaving: AbortSignal
): Promise<LinearConnectionStatus> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'linear.status', undefined, {
        timeoutMs: 15_000,
        admissionSignal: leaving
      })
    : window.api.linear.status()
}

export async function linearConnectForTarget(
  target: RuntimeClientTarget,
  access: string | { viaClaude: true },
  pin?: IntegrationHostWritePin
): Promise<LinearConnectResult> {
  const args = typeof access === 'string' ? { apiKey: access } : access
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'linear.connect', args, { timeoutMs: 30_000, ...pin })
    : window.api.linear.connect(args)
}

export async function linearChooseConnectionForTarget(
  target: RuntimeClientTarget,
  choice: LinearConnectionChoice,
  pin?: IntegrationHostWritePin
): Promise<LinearConnectionStatus> {
  return callRuntimeRpc(
    target,
    'linear.chooseConnection',
    { choice },
    { timeoutMs: 15_000, ...pin }
  )
}

export async function linearTestConnectionForTarget(
  target: RuntimeClientTarget,
  workspaceId: string,
  pin?: IntegrationHostWritePin
): Promise<LinearConnectResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc(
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
  pin?: IntegrationHostWritePin
): Promise<void> {
  if (target.kind === 'environment') {
    await callRuntimeRpc(
      target,
      'linear.disconnect',
      { workspaceId },
      { timeoutMs: 15_000, ...pin }
    )
    return
  }
  await window.api.linear.disconnect({ workspaceId })
}
