import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcAnyMethodDeclaration, RpcRequest, RpcMethod } from '../core'
import type { OrchestrationEntryCaller } from '../../orchestration/addressing/orchestration-caller-identity'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import type { LazyRpcMethodGroup } from '../lazy-rpc-method-group'

export type DispatcherOptions = {
  runtime: OrcaRuntimeService
  methods: readonly RpcAnyMethodDeclaration[]
  /** Optional lazy method groups loaded on first dispatch of a matching method name. */
  lazyGroups?: readonly LazyRpcMethodGroup[]
  /** Pins every call to this scope, for in-process bridges that relay a non-owner caller. */
  callerScope?: RpcCallerScope
}

export type AdmittedUnaryCall = {
  request: RpcRequest
  method: RpcMethod
  params: unknown
  caller: OrchestrationEntryCaller | undefined
}
