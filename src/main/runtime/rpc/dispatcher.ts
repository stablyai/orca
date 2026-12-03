import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { afterRequestWrites } from '../../persistence/request-write-scope'
import {
  isStreamingMethod,
  type RpcAnyMethodDeclaration,
  type RpcEnvelopeMeta,
  type RpcMethod,
  type RpcRequest,
  type RpcResponse,
  type RpcStreamingMethod
} from './core'
import { guardedRpcCallContext, rpcCallContext } from './rpc-call-context'
import { successResponse } from './responses/rpc-response'
import { emulatorProbe, emulatorProbeError } from '../../emulator/emulator-probe'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { OrchestrationEntryCaller } from '../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationDispatchRouting } from './orchestration/orchestration-dispatch-routing'
import type { RpcDispatchStreamingOptions } from './dispatch/dispatcher-stream-options'
import { mapDispatcherError } from './responses/dispatcher-error-response'
import { createDispatcherStreamingFeatureEmitter } from './dispatch/dispatcher-streaming-feature-emitter'
import { recordRuntimeFeatureInteraction } from './dispatch/runtime-feature-interaction'
import type { RpcCallerScope } from './callers/rpc-caller-scope'
import { runWithActiveRpcCaller } from './callers/active-call'
import { admitRpcRequest } from './dispatch/rpc-request-admission-prologue'
import { resolveOrcadFeatureRequirement, rpcMethodFeatureWait } from './startup/orcad-readiness'
import { LazyRpcMethodLoader, type LazyRpcMethodGroup } from './lazy-rpc-method-group'
import { routeBrowserRpc } from './dispatch/browser-rpc-routing'
import {
  LayoutWriteArrivalOrder,
  type LayoutWriteTurn
} from './dispatch/layout-write-arrival-order'

export type DispatcherOptions = {
  runtime: OrcaRuntimeService
  methods: readonly RpcAnyMethodDeclaration[]
  /** Optional lazy method groups loaded on first dispatch of a matching method name. */
  lazyGroups?: readonly LazyRpcMethodGroup[]
  /** Pins every call to this scope, for in-process bridges that relay a non-owner caller. */
  callerScope?: RpcCallerScope
}

type AdmittedUnaryCall = {
  request: RpcRequest
  method: RpcMethod
  params: unknown
  caller: OrchestrationEntryCaller | undefined
  /** A layout write's place among the layout writes that arrived before it. */
  turn?: LayoutWriteTurn | null
}

export class RpcDispatcher {
  private readonly runtime: OrcaRuntimeService
  private readonly lazyLoader: LazyRpcMethodLoader
  private readonly orchestrationRouting: OrchestrationDispatchRouting
  private readonly pinnedCallerScope: RpcCallerScope | undefined
  private readonly layoutWrites = new LayoutWriteArrivalOrder()

  constructor({ runtime, methods, lazyGroups = [], callerScope }: DispatcherOptions) {
    this.runtime = runtime
    this.pinnedCallerScope = callerScope
    this.lazyLoader = new LazyRpcMethodLoader(methods, lazyGroups)
    this.orchestrationRouting = new OrchestrationDispatchRouting(runtime)
  }

  /** Loads the lazy group serving `methodName`, if any, so a caller can recheck state before dispatching. */
  async ensureMethodLoaded(methodName: string): Promise<void> {
    await this.lazyLoader.ensureMethodLoaded(methodName)
  }

  async dispatch(request: RpcRequest, options?: RpcDispatchStreamingOptions): Promise<RpcResponse> {
    traceLayoutWrite('arrive', request)
    const meta = this.meta()
    const pendingAdmission = this.admit(
      request,
      options,
      meta,
      (method: RpcMethod | RpcStreamingMethod): method is RpcMethod => !isStreamingMethod(method)
    )
    const admission =
      pendingAdmission instanceof Promise ? await pendingAdmission : pendingAdmission
    if ('rejected' in admission) {
      return admission.rejected
    }

    // Only request/response dispatch probes emulator calls; streaming-unary retains its existing behavior.
    const probeEmulator = request.method.startsWith('emulator.')
    if (probeEmulator) {
      emulatorProbe(`rpc ${request.method}`, request.params)
    }
    try {
      const featureWait = rpcMethodFeatureWait(
        resolveOrcadFeatureRequirement(admission.method.requires, admission.params),
        [options?.signal, options?.connectionSignal]
      )
      if (featureWait) {
        // A write waiting on a feature holds no later write for as long as that can take.
        admission.turn?.leave()
        await featureWait
      }
      options?.beforeInvoke?.()
      const result = await this.invokeUnary(admission, options).finally(() =>
        admission.turn?.leave()
      )
      return successResponse(request.id, meta, result)
    } catch (error) {
      admission.turn?.leave()
      options?.onHandlerError?.(error)
      if (probeEmulator) {
        emulatorProbeError(`rpc ${request.method}`, error, {
          params: request.params
        })
      }
      return mapDispatcherError(request, meta, error)
    }
  }

  async dispatchStreaming(
    rawRequest: RpcRequest,
    reply: (response: string) => void,
    options?: RpcDispatchStreamingOptions
  ): Promise<void> {
    return this.dispatchStreamingObjects(
      rawRequest,
      (response) => reply(JSON.stringify(response)),
      options
    )
  }

  // Transport callbacks must clone or encode synchronously before runtime-owned values change.
  async dispatchStreamingObjects(
    rawRequest: RpcRequest,
    reply: (response: RpcResponse) => void,
    options?: RpcDispatchStreamingOptions
  ): Promise<void> {
    const meta = this.meta()
    const pendingAdmission = this.admit(
      rawRequest,
      options,
      meta,
      (_method: RpcMethod | RpcStreamingMethod): _method is RpcMethod | RpcStreamingMethod => true
    )
    const admission =
      pendingAdmission instanceof Promise ? await pendingAdmission : pendingAdmission
    if ('rejected' in admission) {
      reply(admission.rejected)
      return
    }
    const { method, request, params, caller, turn } = admission
    const featureWait = rpcMethodFeatureWait(
      resolveOrcadFeatureRequirement(method.requires, params),
      [options?.signal, options?.connectionSignal]
    )
    if (featureWait) {
      turn?.leave()
      try {
        await featureWait
      } catch (error) {
        reply(mapDispatcherError(request, meta, error))
        return
      }
    }

    if (!isStreamingMethod(method)) {
      try {
        const result = await this.invokeUnary(
          { method, request, params, caller, turn },
          options
        ).finally(() => turn?.leave())
        reply(successResponse(request.id, meta, result))
      } catch (error) {
        reply(mapDispatcherError(request, meta, error))
      }
      return
    }

    const { emit, recordedFeatureInteractions } = createDispatcherStreamingFeatureEmitter(
      this.runtime,
      request,
      meta,
      reply
    )
    try {
      const result = await method.handler(
        params,
        rpcCallContext(this.runtime, request, options, this.pinnedCallerScope, caller, params),
        emit
      )
      recordRuntimeFeatureInteraction(
        this.runtime,
        request.method,
        result,
        recordedFeatureInteractions,
        request.params
      )
    } catch (error) {
      reply(mapDispatcherError(request, meta, error))
    }
  }

  private admit<M extends RpcMethod | RpcStreamingMethod>(
    request: RpcRequest,
    options: RpcDispatchStreamingOptions | undefined,
    meta: RpcEnvelopeMeta,
    isTransportSupported: (method: RpcMethod | RpcStreamingMethod) => method is M
  ) {
    const deps = { runtime: this.runtime, registry: this.lazyLoader.registry, meta }
    return this.layoutWrites.admit(this.lazyLoader, request.method, () =>
      admitRpcRequest(
        { ...deps, pinnedCallerScope: this.pinnedCallerScope },
        request,
        options,
        isTransportSupported
      )
    )
  }

  private async invokeUnary(
    { request, method, params, caller, turn }: AdmittedUnaryCall,
    options: RpcDispatchStreamingOptions | undefined
  ): Promise<unknown> {
    await turn?.ready
    // Main may route a browser command to a client or the desktop, whose answer can need a write.
    if (request.method.startsWith('browser.')) {
      turn?.leave()
    }
    const { runtime, pinnedCallerScope: scope } = this
    const context = guardedRpcCallContext(runtime, request, options, scope, caller, params)
    const browser = await routeBrowserRpc(runtime, request, params, context)
    if (browser.handled) {
      return browser.result
    }

    const { compatibility, legacyCoordinator } = await this.orchestrationRouting.resolveLegacy(
      request,
      params,
      caller,
      context.signal
    )
    if (compatibility.handled) {
      return compatibility.result
    }
    const effectiveParams = compatibility.params ?? params
    // Before this Orca's receipts: the server that owns the worker keeps the receipt, under the caller's scoped key.
    const remote = await this.orchestrationRouting.routeRemoteOwned(
      method,
      request,
      effectiveParams,
      context
    )
    if (remote.handled) {
      recordRuntimeFeatureInteraction(
        runtime,
        request.method,
        remote.result,
        undefined,
        request.params
      )
      return remote.result
    }
    const result = await this.orchestrationRouting.runWithMutationReceipt(
      request,
      effectiveParams,
      context,
      legacyCoordinator,
      (callerFingerprint, mutation) => {
        const legacyCoordinatorRunId = legacyCoordinator?.revalidate()
        // Switch point: with main owning the layout, no reply goes out before the writes its call queued commit.
        // A layout-write method's reply already waits, and names the frame after its writes.
        const answer = (call: () => unknown): unknown =>
          ORCA_LAYOUT_OWNER_IS_MAIN && method.answersLayoutWrite !== true
            ? afterRequestWrites(async () => call())
            : call()
        return runWithActiveRpcCaller(
          context.caller,
          () =>
            answer(() => {
              // Before the handler's write queues: a later write's turn resumes only after it.
              turn?.leave()
              traceLayoutWrite('start', request)
              return method.handler(effectiveParams, {
                ...context,
                authenticatedCallerFingerprint:
                  mutation?.identity.callerFingerprint ?? callerFingerprint,
                recordMutationReceipt: mutation?.recordReceipt,
                markWorkerDoneMutationEffectFree: mutation?.markWorkerDoneEffectFree,
                markMutationEffectPossible: mutation?.markEffectPossible,
                checkpointMutationReceipt: mutation?.checkpointReceipt,
                pendingMutationCheckpoint: mutation?.pendingCheckpoint,
                orchestrationMutation: mutation?.identity,
                replayedMutationReceipt: mutation?.replayedReceipt,
                legacyCoordinatorRunId,
                legacyCoordinatorAuthority: legacyCoordinator?.authority,
                revalidateLegacyCoordinator: legacyCoordinator?.revalidate,
                orchestrationCompatibilityCallerAuthority:
                  compatibility.orchestrationCompatibilityCallerAuthority,
                orchestrationCompatibilityEvidence: request.orchestrationCompatibilityEvidence
              })
            }),
          request.orchestrationCompatibilityEvidence?.agentSessionId,
          context.deviceSelf?.clientInstanceId()
        )
      }
    )
    if (request.method.startsWith('orchestration.')) {
      queueMicrotask(() => {
        void runtime.refreshAgentSenderAssociations?.().catch((error) => {
          console.warn('[runtime] Sender identity publication failed', error)
        })
      })
    }
    recordRuntimeFeatureInteraction(runtime, request.method, result, undefined, request.params)
    return result
  }

  private meta(): RpcEnvelopeMeta {
    return { runtimeId: this.runtime.getRuntimeId() }
  }
}

// TEMP(tab_closed trace): remove before merge.
function traceLayoutWrite(stage: string, request: RpcRequest): void {
  if (request.method !== 'terminal.create' && request.method !== 'layout.apply') {
    return
  }
  const params = (request.params ?? {}) as Record<string, unknown>
  const command = (params.command ?? params.windowTabCreate ?? {}) as Record<string, unknown>
  console.log(
    `[TRACE-MAIN] ${stage} ${request.method} ${String(command.type)} ${JSON.stringify(command.tabId ?? command.tabIds ?? params.tabId)} ${Date.now()}`
  )
}
