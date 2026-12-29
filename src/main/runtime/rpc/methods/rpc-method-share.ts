// What a teammate's Orca may ask a shared host, read off each method's own `share` decision.
import type { RegisteredRpcMethod } from './rpc-method-registry'

/** The methods a share allows, by name. */
export function botShareMethodNames(
  methods: readonly RegisteredRpcMethod[]
): RegisteredRpcMethod['name'][] {
  return methods.filter((method) => method.share !== 'not-shared').map((method) => method.name)
}
