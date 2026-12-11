import type {
  RpcEnvelopeMeta,
  RpcMethod,
  RpcRequest,
  RpcResponse,
  RpcStreamingMethod
} from '../core'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import type { RpcDispatchStreamingOptions } from './dispatcher-stream-options'
import type { OrchestrationEntryCaller } from '../../orchestration/addressing/orchestration-caller-identity'
import { errorResponse } from '../responses/rpc-response'
import { mapDispatcherError } from '../responses/dispatcher-error-response'
import { reportAgentShareFailure } from '../../../telemetry/agent-share-failure'
import { admitBotShareCall } from './bot-share-call-admission'
import { browserTarget, reachesHostWindow } from '../../../bots/team-share/teammate-rules'
import { withOwnTabList } from '../../browser/tabs/teammate-own-tab-list'
import {
  runsInSharedList,
  teammateBrowserBucket
} from '../../../bots/team-share/teammate-browser-methods'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import {
  admitTeammateCall,
  teammateAgentRefusal
} from '../../../bots/team-share/teammate-call-admission'
import { rpcCallContext } from '../rpc-call-context'
import { teammateHomeFirst } from '../../../bots/team-share/teammate-home-first'

const HOST_WINDOW_REFUSAL =
  "A teammate's pages and navigation stay on their own computer, never on the host's window."

type BotShareCallerScope = Extract<RpcCallerScope, { kind: 'bot-share' }>

export type AdmittedRpcRequest<M extends RpcMethod | RpcStreamingMethod> = {
  method: M
  request: RpcRequest
  caller: OrchestrationEntryCaller | undefined
  params: unknown
}

export function admitBotShareScopedRequest<M extends RpcMethod | RpcStreamingMethod>(args: {
  runtime: OrcaRuntimeService
  meta: RpcEnvelopeMeta
  pinnedCallerScope?: RpcCallerScope
  options: RpcDispatchStreamingOptions | undefined
  callerScope: BotShareCallerScope
  admitted: AdmittedRpcRequest<M>
}): Promise<AdmittedRpcRequest<M> | { rejected: RpcResponse }> | { rejected: RpcResponse } {
  const { runtime, meta, pinnedCallerScope, options, callerScope, admitted } = args
  const { method, request, caller } = admitted
  const reject = (rejected: RpcResponse) => ({ rejected })

  // Every teammate call, either tier: nothing it opens, focuses or drives lands on the host's window.
  // A browser call's bucket (`TEAMMATE_BROWSER_METHODS`) and list are decided once, here.
  const admitTeammate = (
    ownList: string | undefined,
    answersOwnList: boolean,
    resolvedPage?: string
  ) => {
    const inOwnList = ownList !== undefined
    if (
      reachesHostWindow(method.name, admitted.params, {
        pairedDeviceId: options?.pairedDeviceId,
        pageDeviceOf: (page) => {
          const pageRegistry = getRuntimeBrowserPageRegistry(runtime)
          const clientPage =
            pageRegistry.getPage(page) ??
            (resolvedPage !== undefined ? pageRegistry.getPage(resolvedPage) : undefined)
          return clientPage ? (clientPage.pairedDeviceId ?? null) : undefined
        },
        inOwnList
      })
    ) {
      reportAgentShareFailure({ stage: 'admission_refused', reason: 'host_window' })
      return reject(errorResponse(request.id, meta, 'forbidden', HOST_WINDOW_REFUSAL))
    }
    const context = rpcCallContext(
      runtime,
      request,
      options,
      pinnedCallerScope,
      caller,
      admitted.params
    )
    const refusal = teammateAgentRefusal(context, callerScope, method.name, admitted.params)
    const answered = refusal
      ? Promise.resolve({ refusal })
      : callerScope.workspaceTier
        ? admitTeammateCall(context, callerScope, admitted)
        : admitBotShareCall(runtime, callerScope, method.share, admitted.params).then((answer) =>
            'refusal' in answer ? answer : { ...admitted, params: answer.params }
          )
    return answered.then(
      (answer) => {
        if (!('refusal' in answer)) {
          return answersOwnList
            ? { ...answer, method: withOwnTabList(answer.method, runtime, ownList ?? null) }
            : answer
        }
        reportAgentShareFailure({ stage: 'admission_refused', reason: answer.refusal })
        return reject(errorResponse(request.id, meta, 'not_found', answer.refusal))
      },
      (error) => reject(mapDispatcherError(request, meta, error))
    )
  }

  const bucket = teammateBrowserBucket(method.name)
  if (bucket === undefined) {
    // Their Home is in their own list before any tab-list call of theirs reads or writes it; the
    // owner's view of their list opens nothing for them.
    return method.name.startsWith('session.tabs.') &&
      callerScope.viewedBy === undefined &&
      !callerScope.viewsOwnerList
      ? teammateHomeFirst(runtime, callerScope).then(() => admitTeammate(undefined, false))
      : admitTeammate(undefined, false)
  }
  if (bucket === 'refused') {
    reportAgentShareFailure({ stage: 'admission_refused', reason: 'host_window' })
    return reject(errorResponse(request.id, meta, 'forbidden', HOST_WINDOW_REFUSAL))
  }
  const target = browserTarget(admitted.params)
  const rawPage =
    typeof admitted.params === 'object' &&
    admitted.params !== null &&
    'page' in admitted.params &&
    typeof admitted.params.page === 'string' &&
    admitted.params.page.length > 0
      ? admitted.params.page
      : undefined
  return runtime
    .browserTabListOf(target, callerScope)
    .then(async (ownList) => {
      // Resolve copied tab aliases before the host-window fence so they cannot bypass client-page ownership checks.
      const resolvedPage =
        rawPage && !getRuntimeBrowserPageRegistry(runtime).getPage(rawPage)
          ? await runtime.resolveBrowserPageReference?.(rawPage, target.worktree)
          : rawPage
      // A list they share with the owner (a worker workspace's, his own): as his call runs.
      return ownList === undefined &&
        target.worktree &&
        runsInSharedList(method.name, admitted.params)
        ? admitTeammate(undefined, false, resolvedPage)
        : admitTeammate(ownList, bucket === 'ownList', resolvedPage)
    })
    .catch((error) => reject(mapDispatcherError(request, meta, error)))
}
