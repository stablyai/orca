import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  QuiboSecretsSchema,
  type QuiboSecretAddress,
  type QuiboSecrets
} from '../../../../shared/quibo/organisation-secrets'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'

/** `needs-update`: an older Quibo on that computer. `no-answer`: a change may still have been made. */
export type QuiboSecretsAnswer = QuiboSecrets | { status: 'needs-update' } | { status: 'no-answer' }

async function secretsRpc(
  target: RuntimeClientTarget,
  method: 'quibo.listSecrets' | 'quibo.setSecret' | 'quibo.deleteSecret',
  params: object,
  timeoutMs: number
): Promise<QuiboSecretsAnswer> {
  try {
    return QuiboSecretsSchema.parse(
      await callRuntimeRpc<unknown>(target, method, params, { timeoutMs })
    )
  } catch (error) {
    return {
      status: hasRuntimeRpcErrorCode(error, 'method_not_found') ? 'needs-update' : 'no-answer'
    }
  }
}

export const listQuiboSecretsRpc = (
  target: RuntimeClientTarget,
  listing: { orgName: string; projectId?: string }
): Promise<QuiboSecretsAnswer> => secretsRpc(target, 'quibo.listSecrets', listing, 15_000)

/** Longer, because an organisation's secret is then given to each of its apps. */
export const setQuiboSecretRpc = (
  target: RuntimeClientTarget,
  secret: QuiboSecretAddress & { value: string }
): Promise<QuiboSecretsAnswer> => secretsRpc(target, 'quibo.setSecret', secret, 45_000)

export const deleteQuiboSecretRpc = (
  target: RuntimeClientTarget,
  address: QuiboSecretAddress
): Promise<QuiboSecretsAnswer> => secretsRpc(target, 'quibo.deleteSecret', address, 45_000)

/** After an organisation left this computer: false when an app may still have a copy of its secrets. */
export async function withdrawForgottenSecrets(): Promise<boolean> {
  const answer = await callRuntimeRpc<{ complete?: unknown }>(
    { kind: 'local' },
    'quibo.withdrawForgottenSecrets',
    undefined,
    { timeoutMs: 45_000 }
  ).catch(() => null)
  return answer?.complete === true
}
