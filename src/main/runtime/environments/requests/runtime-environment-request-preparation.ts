import type * as Rpc from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { KnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import {
  prepareManagedRuntimeRequest,
  type ManagedRuntimeCallPreparation
} from '../managed-orcad/runtime-environment-managed-tunnel'
import {
  runtimeEnvironmentRevisionFailure,
  socketProvenRevisionFailure
} from './runtime-environment-revision-guard'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { withRemoteRuntimeRequestUnsent } from '#shared/remote-runtime/remote-runtime-client-error'
import { withWslHostRuntimeCallRequestUnsent } from '../../../wsl/host-lifecycle/wsl-host-gate'

type Expected = { pairingRevision: number | undefined; runtimeId: string | undefined }

/**
 * Prepares the server for a request and holds it to its caller's pairing fence. A recipe VM wake
 * this request asked for re-pairs the server; the caller's fence named the pairing before that
 * wake, so it is checked against the record from before it, and past the fence the request
 * expects the pairing its own wake made, whatever process now serves it. Any other change still
 * refuses the request.
 */
export async function prepareFencedRuntimeRequest(
  userDataPath: string,
  environmentId: string,
  method: string,
  preparation: ManagedRuntimeCallPreparation | undefined,
  expected: Expected,
  signal?: AbortSignal
): Promise<
  | { failure: Rpc.RuntimeRpcResponse<never> }
  | { failure: null; environment: KnownRuntimeEnvironment; expected: Expected }
> {
  // A stale caller is refused before its request can wake (and re-pair) a VM.
  const stale = socketProvenRevisionFailure(
    await resolveEnvironment(userDataPath, environmentId),
    expected.pairingRevision,
    method,
    expected.runtimeId
  )
  if (stale) {
    return { failure: stale }
  }
  let prepared: Awaited<ReturnType<typeof prepareManagedRuntimeRequest>>
  try {
    prepared = await prepareManagedRuntimeRequest(
      userDataPath,
      environmentId,
      preparation,
      method,
      signal
    )
  } catch (error) {
    // Preparation can reconnect or wake a host, but the method frame does not exist yet. Only
    // coded transport errors and exact call-guard refusals carry proof; arbitrary failures do not.
    if (!(error instanceof Error)) {
      throw error
    }
    const unsent = withRemoteRuntimeRequestUnsent(error)
    throw method === 'worktree.create' || method === 'agent.launch'
      ? withWslHostRuntimeCallRequestUnsent(unsent)
      : unsent
  }
  const { environment, wokenPairingRevision: woken } = prepared
  const failure =
    woken === null
      ? socketProvenRevisionFailure(
          environment,
          expected.pairingRevision,
          method,
          expected.runtimeId
        )
      : (socketProvenRevisionFailure(
          prepared.before,
          expected.pairingRevision,
          method,
          expected.runtimeId
        ) ??
        // Past its own wake, the request is held to exactly the pairing that wake made.
        runtimeEnvironmentRevisionFailure(environment, woken, method))
  if (failure) {
    return { failure }
  }
  return {
    failure: null,
    environment,
    expected:
      woken === null
        ? expected
        : {
            pairingRevision: expected.pairingRevision === undefined ? undefined : woken,
            // The resumed server may be a new process the saved record has not learned yet; the
            // new pairing already authenticates it.
            runtimeId: undefined
          }
  }
}
