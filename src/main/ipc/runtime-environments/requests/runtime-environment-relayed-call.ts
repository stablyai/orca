// callRuntimeEnvironment for a relayed WSL host: a paired machine's own WSL host, reached only
// through that machine's relay (relayed-wsl-host-calls.ts). Each option maps explicitly; one the
// relay can't honour is refused before anything is sent, never silently dropped.
import { relayedWslHostCall } from '../relayed-wsl/relayed-wsl-host-calls'
import type * as Rpc from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { CallOptions } from './runtime-environment-transport-routing'
import {
  isBitbucketDraftCreation,
  relayedBitbucketDraftCreationError
} from '../../../../shared/source-control/hosted-review/bitbucket-draft-creation-safety'

export const RELAYED_WSL_UNSUPPORTED_CALL = 'relayed_wsl_unsupported_call'

/** Options whose meaning names the machine's own socket or runtime: the relay can't keep them. */
function unsupportedRelayedOption(
  envelope: Rpc.RuntimeOrchestrationEnvelope | undefined,
  options: CallOptions | undefined
): string | null {
  if (options?.prepareGuard || options?.prepareRequest) {
    return 'a request guard'
  }
  // The relay names the host itself; an orchestration envelope's fences were minted for one runtime.
  const fenced = Object.entries(envelope ?? {}).some(
    ([key, value]) => key !== 'orchestrationRequestId' && value !== undefined
  )
  if (fenced) {
    return 'an orchestration envelope'
  }
  if (options?.preparation?.wslStart || options?.preparation?.recipeVmHoldMs !== undefined) {
    return 'a host start preparation'
  }
  return null
}

export function callRelayedRuntimeEnvironment(
  userDataPath: string,
  selector: string,
  method: string,
  params: unknown,
  call: {
    timeoutMs?: number
    expectedEnvironmentPairingRevision?: number
    envelope?: Rpc.RuntimeOrchestrationEnvelope
    options?: CallOptions
  }
): Promise<Rpc.RuntimeRpcResponse<unknown>> {
  const { options, envelope } = call
  // Draft creation must not use this relay's cached-only runtime pin.
  if (method === 'hostedReview.create' && isBitbucketDraftCreation(params)) {
    return Promise.resolve({
      id: method,
      ok: false,
      error: { code: RELAYED_WSL_UNSUPPORTED_CALL, message: relayedBitbucketDraftCreationError() }
    })
  }
  const unsupported = unsupportedRelayedOption(envelope, options)
  if (unsupported) {
    return Promise.resolve({
      id: method,
      ok: false,
      error: {
        code: RELAYED_WSL_UNSUPPORTED_CALL,
        message: `${method} with ${unsupported} can't go to a WSL host reached through another computer.`
      }
    })
  }
  // A poll or a preflight read never wakes the host. A call tagged wake (a person's) does; an
  // untagged one wakes only a host not listed idle, and is passive while the machine lists it
  // idle. A caller's own background tag wins over its wake.
  const background =
    options?.background === true ||
    options?.preparation?.background === true ||
    options?.observeOnly === true
  const wake = !background && (options?.wake === true || options?.preparation?.wake === true)
  const relayed = relayedWslHostCall(userDataPath, {
    selector,
    method,
    params,
    timeoutMs: call.timeoutMs,
    responseTimeoutMs: options?.responseTimeoutMs,
    // Checked against the paired machine's pairing: a re-pair of it refuses the call.
    expectedEnvironmentPairingRevision: call.expectedEnvironmentPairingRevision,
    // Checked against the runtime this host last answered with through the relay.
    expectedEnvironmentRuntimeId: options?.expectedEnvironmentRuntimeId,
    ...(background ? { background: true } : {}),
    ...(wake ? { wake: true } : {}),
    ...(envelope?.orchestrationRequestId
      ? { orchestrationRequestId: envelope.orchestrationRequestId }
      : {}),
    signal: options?.signal,
    onDispatched: options?.onDispatched
  })
  if (!relayed) {
    throw new Error(`Not a relayed WSL host: ${selector}`)
  }
  return relayed
}
