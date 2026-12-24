import type { RpcResultByMethod } from '../../../../shared/rpc-contract/rpc-result-by-method'
import type { ALL_RPC_METHODS } from '../methods/rpc-method-registry'

type RegisteredMethod = (typeof ALL_RPC_METHODS)[number]

type IsAny<T> = 0 extends 1 & T ? true : false

type HostResult<Name extends keyof RpcResultByMethod> = Awaited<
  ReturnType<Extract<RegisteredMethod, { readonly name: Name }>['handler']>
>

type MismatchedResult = {
  [Name in keyof RpcResultByMethod]: IsAny<HostResult<Name>> extends true
    ? Name
    : [HostResult<Name>] extends [RpcResultByMethod[Name]]
      ? never
      : Name
}[keyof RpcResultByMethod]

type AssertNever<T extends never> = T

/** Every reply in RpcResultByMethod is one its registered handler can give. */
export type RpcResultTypeParity = AssertNever<MismatchedResult>
