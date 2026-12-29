import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type {
  TypedCallRest,
  TypedReplyMethod,
  UntypedReplyMethod
} from '#shared/rpc-contract/rpc-typed-call'
import { getHostOperationOwnership } from '../../../../../shared/execution-host/host-operation-ownership'
import { callRuntimeRpc } from './runtime-rpc-call'
import type { HostRoute } from '../targets/runtime-client-target'
import {
  captureHostIdentityFence,
  isHostIdentityFenceCurrent
} from '@/runtime/rpc/environment-revisions/host-identity-fence'
import { translate } from '@/i18n/i18n'

/** The host behind the route changed while the call was in flight; it may or may not have run. */
export class HostRouteUnverifiableError extends Error {
  readonly verdict = 'unverifiable'
  constructor(readonly method: string) {
    super(
      translate(
        'auto.runtime.errors.hostChangedInFlight',
        'The host changed while {{method}} was in flight; refresh to see whether it ran.',
        { method }
      )
    )
    this.name = 'HostRouteUnverifiableError'
  }
}

type HostRouteCallOptions = Pick<
  NonNullable<Parameters<typeof callRuntimeRpc>[3]>,
  'timeoutMs' | 'signal' | 'expectedEnvironmentRuntimeId' | 'background'
>

/**
 * Calls a host-owned method on the host the route names. Params stay endpoint-relative: the domain
 * adapter derives them from the same resource ref as the route. A reply whose identity fence moved
 * is never applied or retried; snapshot readers add their own data fence on top.
 */
export async function callHostRoute<Method extends TypedReplyMethod>(
  route: HostRoute,
  method: Method,
  ...rest: TypedCallRest<Method, HostRouteCallOptions>
): Promise<RpcResultByMethod[Method]>
export async function callHostRoute<TResult, Method extends RpcMethodName = RpcMethodName>(
  route: HostRoute,
  method: UntypedReplyMethod<Method, RpcMethodName>,
  params?: unknown,
  options?: HostRouteCallOptions
): Promise<NoInfer<TResult>>
export async function callHostRoute<TResult>(
  route: HostRoute,
  method: RpcMethodName,
  params?: unknown,
  options: HostRouteCallOptions = {}
): Promise<TResult> {
  const ownership = getHostOperationOwnership(method)
  if (ownership === null || ownership === 'client') {
    throw new Error(`${method} is not a host-owned operation`)
  }
  const fence = captureHostIdentityFence(route)
  const result = await callRuntimeRpc<TResult>(route.target, method, params, {
    ...options,
    expectedEnvironmentPairingRevision: fence.pairingRevision
  })
  if (!isHostIdentityFenceCurrent(fence)) {
    throw new HostRouteUnverifiableError(method)
  }
  return result
}
