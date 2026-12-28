import { DEFAULT_LAZY_RPC_METHOD_GROUPS, EAGER_RPC_METHODS } from './eager-rpc-method-registry'

/** Every method a host can answer: the eager list and each lazy group's. */
export type RegisteredRpcMethod =
  | (typeof EAGER_RPC_METHODS)[number]
  | Awaited<ReturnType<(typeof DEFAULT_LAZY_RPC_METHOD_GROUPS)[number]['load']>>[number]

/** For tests and the params catalog; a host loads each group on its first call. */
export async function loadAllRpcMethods(): Promise<readonly RegisteredRpcMethod[]> {
  const methods: RegisteredRpcMethod[] = [...EAGER_RPC_METHODS]
  for (const group of DEFAULT_LAZY_RPC_METHOD_GROUPS) {
    methods.push(...(await group.load()))
  }
  return methods
}
