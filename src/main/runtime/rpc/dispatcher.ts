import { isMobileTaskFileCall } from './server/mobile-task-file-call'
import { afterRequestWrites } from '../../persistence/request-write-scope'
import {
  isStreamingMethod,
  type RpcAnyMethodDeclaration,
  type RpcContext,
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
import type { AdmittedUnaryCall } from './dispatch/admitted-unary-call'
import { OrchestrationDispatchRouting } from './orchestration/orchestration-dispatch-routing'
import type { RpcDispatchStreamingOptions } from './dispatch/dispatcher-stream-options'
import { mapDispatcherError } from './responses/dispatcher-error-response'
import { createDispatcherStreamingFeatureEmitter } from './dispatch/dispatcher-streaming-feature-emitter'
import { keepReadRunActedOn } from './dispatch/keep-read-run'
import { recordRuntimeFeatureInteraction } from './dispatch/runtime-feature-interaction'
import type { RpcCallerScope } from './callers/rpc-caller-scope'
import { runWithActiveRpcCaller } from './callers/active-call'
import { actingShareScopeOf } from '../../bots/team-share/teammate-view-caller'
import { activeRpcDesktopBridgeRequester } from '../desktop-browser-bridge/desktop-browser-bridge-requester'
import { dispatchInAgentTab } from './dispatch/agent-tab-dispatch'
import { admitRpcRequest } from './dispatch/rpc-request-admission-prologue'
import { resolveOrcadFeatureRequirement, rpcMethodFeatureWait } from './startup/orcad-readiness'
import { LazyRpcMethodLoader, type LazyRpcMethodGroup } from './lazy-rpc-method-group'
import { trackOrchestrationRequest } from '../orchestration/pending-orchestration-requests'
import { beginTrackedRpcCall, traceTrackedRpcCall } from '../../observability/slow-rpc-trace'

export type DispatcherOptions = {
  runtime: OrcaRuntimeService
  methods: readonly RpcAnyMethodDeclaration[]
  /** Optional lazy method groups loaded on first dispatch of a matching method name. */
  lazyGroups?: readonly LazyRpcMethodGroup[]
  /** Pins every call to this scope, for in-process bridges that relay a non-owner caller. */
  callerScope?: RpcCallerScope
}

export class RpcDispatcher {
  private readonly runtime: OrcaRuntimeService
  private readonly lazyLoader: LazyRpcMethodLoader
  private readonly orchestrationRouting: OrchestrationDispatchRouting
  private readonly pinnedCallerScope: RpcCallerScope | undefined

  constructor({ runtime, methods, lazyGroups = [], callerScope }: DispatcherOptions) {
    this.runtime = runtime
    this.pinnedCallerScope = callerScope
    this.lazyLoader = new LazyRpcMethodLoader(methods, lazyGroups)
    this.orchestrationRouting = new OrchestrationDispatchRouting(runtime)
  }

  /** Loads the lazy group serving `methodName`, if any; returns its caller policy, null if unregistered. */
  async ensureMethodLoaded(methodName: string) {
    return await this.lazyLoader.loadMethod(methodName)
  }

  async dispatch(request: RpcRequest, options?: RpcDispatchStreamingOptions): Promise<RpcResponse> {
    const { method, params } = request
    const signals = [options?.signal, options?.connectionSignal]
    const run = (): Promise<RpcResponse> => this.dispatchUntraced(request, options)
    return traceTrackedRpcCall({ scope: 'local', method, params, signals }, run)
  }

  private async dispatchUntraced(
    request: RpcRequest,
    options?: RpcDispatchStreamingOptions
  ): Promise<RpcResponse> {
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
        await featureWait
      }
      options?.beforeInvoke?.()
      const invocation = this.invokeUnary(admission, options)
      const result = await trackOrchestrationRequest(request.method, invocation)
      return successResponse(request.id, meta, result)
    } catch (error) {
      options?.onHandlerError?.(error)
      if (probeEmulator) {
        emulatorProbeError(`rpc ${request.method}`, error, { params: request.params })
      }
      return mapDispatcherError(request, meta, error)
    }
  }

  async dispatchStreaming(
    rawRequest: RpcRequest,
    reply: (response: string) => void,
    options?: RpcDispatchStreamingOptions
  ): Promise<void> {
    const replyJson = (response: RpcResponse): void => reply(JSON.stringify(response))
    return this.dispatchStreamingObjects(rawRequest, replyJson, options)
  }

  // Transport callbacks must clone or encode synchronously before runtime-owned values change.
  async dispatchStreamingObjects(
    rawRequest: RpcRequest,
    reply: (response: RpcResponse) => void,
    options?: RpcDispatchStreamingOptions
  ): Promise<void> {
    const receivedAt = options?.receivedAt ?? performance.now()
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
    const { method, request, params, caller } = admission
    const signals = [options?.signal, options?.connectionSignal]
    const featureWait = rpcMethodFeatureWait(
      resolveOrcadFeatureRequirement(method.requires, params),
      signals
    )
    if (!isStreamingMethod(method)) {
      let startAt: number | undefined
      let replyAt: number | undefined
      const finish = beginTrackedRpcCall({
        scope: 'remote-server',
        method: request.method,
        requestId: request.id,
        params,
        startedAt: receivedAt,
        readDetails: (doneAt) => ({
          attributes: {
            'rpc.admit_ms': Math.round((startAt ?? replyAt ?? doneAt) - receivedAt),
            ...(startAt !== undefined && {
              'rpc.handler_ms': Math.round((replyAt ?? doneAt) - startAt)
            }),
            'rpc.reply_write_ms': Math.round(doneAt - (replyAt ?? doneAt))
          }
        })
      })
      try {
        if (featureWait) {
          await featureWait
        }
        startAt = performance.now()
        const invocation = this.invokeUnary({ method, request, params, caller }, options)
        const result = await trackOrchestrationRequest(request.method, invocation)
        const response = successResponse(request.id, meta, result)
        replyAt = performance.now()
        reply(response)
      } catch (error) {
        replyAt ??= performance.now()
        try {
          reply(mapDispatcherError(request, meta, error))
        } finally {
          const aborted =
            signals.some((signal) => signal?.aborted) ||
            (error instanceof Error && error.name === 'AbortError')
          finish(aborted ? 'aborted' : 'error')
        }
        return
      }
      finish('ok')
      return
    }
    try {
      if (featureWait) {
        await featureWait
      }
    } catch (error) {
      reply(mapDispatcherError(request, meta, error))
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
    const loadPending = this.lazyLoader.ensureMethodLoaded(request.method)
    const runAdmit = () =>
      admitRpcRequest(
        {
          runtime: this.runtime,
          registry: this.lazyLoader.registry,
          meta,
          pinnedCallerScope: this.pinnedCallerScope
        },
        request,
        options,
        isTransportSupported
      )
    return loadPending ? loadPending.then(runAdmit) : runAdmit()
  }

  private async invokeUnary(
    call: AdmittedUnaryCall,
    options: RpcDispatchStreamingOptions | undefined
  ): Promise<unknown> {
    const { runtime, pinnedCallerScope: scope } = this
    const { request, params, caller } = call
    const context = guardedRpcCallContext(runtime, request, options, scope, caller, params)
    await keepReadRunActedOn(context, request.method, params)
    return dispatchInAgentTab(runtime, request, params, context, (routedParams) =>
      this.invokeRouted({ ...call, params: routedParams }, context)
    )
  }

  private async invokeRouted(
    { request, method, params, caller }: AdmittedUnaryCall,
    context: RpcContext
  ): Promise<unknown> {
    const { runtime } = this
    const { browserRpcRouting } = runtime.parts.browser
    const clientHostedBrowser = await browserRpcRouting.routeToClientPages(
      request.method,
      params,
      context.caller
    )
    if (clientHostedBrowser.handled) {
      const { result } = clientHostedBrowser
      recordRuntimeFeatureInteraction(runtime, request.method, result, undefined, request.params)
      return result
    }
    const desktopBrowser = await browserRpcRouting.routeToDesktopBridge(
      request.method,
      params,
      request.orchestrationCompatibilityEvidence
        ? {
            ...context,
            orchestrationCompatibilityEvidence: request.orchestrationCompatibilityEvidence
          }
        : context
    )
    if (desktopBrowser.handled) {
      return desktopBrowser.result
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
    let effectiveParams = compatibility.params ?? params
    // Before this Orca's receipts: the server that owns the worker keeps the receipt, under the caller's scoped key.
    const remote = await this.orchestrationRouting.routeRemoteOwned(
      method,
      request,
      effectiveParams,
      context
    )
    if (remote.handled) {
      const { result } = remote
      recordRuntimeFeatureInteraction(runtime, request.method, result, undefined, request.params)
      return result
    }
    // A start placed by selector runs here with the host placement chose.
    effectiveParams = remote.params ?? effectiveParams
    let result: unknown
    try {
      result = await this.orchestrationRouting.runWithMutationReceipt(
        request,
        effectiveParams,
        context,
        legacyCoordinator,
        (callerFingerprint, mutation) => {
          const legacyCoordinatorRunId = legacyCoordinator?.revalidate()
          // With main owning the layout, no reply goes out before the writes its call queued commit.
          // A layout-write method's reply already waits, and names the frame after its writes.
          const answer = (call: () => unknown): unknown =>
            method.answersLayoutWrite !== true ? afterRequestWrites(async () => call()) : call()
          return runWithActiveRpcCaller(
            context.caller,
            () =>
              answer(() =>
                method.handler(effectiveParams, {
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
              ),
            request.orchestrationCompatibilityEvidence?.agentSessionId,
            context.deviceSelf?.clientInstanceId(),
            isMobileTaskFileCall(context, request.method),
            activeRpcDesktopBridgeRequester(context, request.orchestrationCompatibilityEvidence),
            actingShareScopeOf(context.callerScope)?.accountId
          )
        }
      )
      // A placed start links its recorded needs to the Dispatch and returns with its reasons.
      result = remote.settled ? await remote.settled(result) : result
    } finally {
      remote.release?.()
    }
    if (request.method.startsWith('orchestration.')) {
      queueMicrotask(() => {
        void runtime.parts.tabs.refreshAgentSenderAssociations().catch((error) => {
          console.warn('[runtime] Sender identity publication failed', error)
        })
      })
    }
    recordRuntimeFeatureInteraction(runtime, request.method, result, undefined, request.params)
    return result
  }

  private meta(): RpcEnvelopeMeta {
    return { runtimeId: this.runtime.parts.host.getRuntimeId() }
  }
}
