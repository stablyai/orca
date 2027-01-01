import type {
  RpcEnvelopeMeta,
  RpcMethod,
  RpcRegistry,
  RpcRequest,
  RpcResponse,
  RpcStreamingMethod
} from '../core'
import {
  AgentShareFailureStreaks,
  reportAgentShareFailure
} from '../../../telemetry/agent-share-failure'
import { errorResponse } from '../responses/rpc-response'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { orchestrationMigrationFence } from '../orchestration/compatibility/orchestration-contract-fence'
import { managedAuthRpcFence } from './managed-auth-rpc-fence'
import { runtimeSourceFence } from './runtime-source-admission'
import type { RpcDispatchStreamingOptions } from './dispatcher-stream-options'
import { mapDispatcherError } from '../responses/dispatcher-error-response'
import { parseRpcRequestParams } from './dispatcher-request-parsing'
import {
  denyRpcMethodForCaller,
  OWNER_RPC_CALLER_SCOPE,
  type RpcCallerScope
} from '../callers/rpc-caller-scope'
import {
  needsOrchestrationCallerResolution,
  resolveOrchestrationSessionCaller,
  type ResolvedOrchestrationRequest
} from '../orchestration/callers/orchestration-session-caller'
import { admitOrchestrationPeerCall } from '../orchestration/callers/orchestration-peer-caller'
import { waitForRestoredWorkerCallerIdentity } from '../orchestration/callers/worker-caller-identity-restore-wait'
import {
  BOT_MEMBER_REFUSED,
  BOT_VIEW_ONLY,
  botMemberRefusalText
} from '#shared/bots/sharing/bot-share-role'
import { botMemberRefusal, botTeamPausedRefusal } from '../../../bots/team-share/bot-member-refusal'
import {
  browserTarget,
  reachesHostWindow,
  teammateMethodClass
} from '../../../bots/team-share/teammate-rules'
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
import { memberTurnRefuses } from '../methods/bots/access/member-turn'

const HOST_WINDOW_REFUSAL =
  "A teammate's pages and navigation stay on their own computer, never on the host's window."

// Reported once per method and app run: a teammate's Orca repeats some calls while it is connected.
const refusedMethods = new AgentShareFailureStreaks()

type RpcRequestAdmissionDeps = {
  runtime: OrcaRuntimeService
  registry: RpcRegistry
  meta: RpcEnvelopeMeta
  pinnedCallerScope?: RpcCallerScope
}

// Both transports must admit/refuse and resolve callers in identical order before handlers.
export function admitRpcRequest<M extends RpcMethod | RpcStreamingMethod>(
  { runtime, registry, meta, pinnedCallerScope }: RpcRequestAdmissionDeps,
  rawRequest: RpcRequest,
  options: RpcDispatchStreamingOptions | undefined,
  isTransportSupported: (method: RpcMethod | RpcStreamingMethod) => method is M
) {
  const reject = (rejected: RpcResponse) => ({ rejected })
  const method = registry.get(rawRequest.method)
  const callerScope = pinnedCallerScope ?? options?.callerScope ?? OWNER_RPC_CALLER_SCOPE
  const denial = denyRpcMethodForCaller(
    callerScope,
    rawRequest.method,
    method?.permission,
    method?.share
  )
  if (denial) {
    if (callerScope.kind === 'bot-share' && callerScope.viewOnly) {
      // Not reported: their Orca asks for the bot list first, and learns from this that it may not.
      const data = { reason: BOT_VIEW_ONLY }
      return reject(errorResponse(rawRequest.id, meta, 'forbidden', denial, data))
    }
    if (callerScope.kind === 'bot-share') {
      // Only a name this host knows is sent; any other is the caller's own text.
      refusedMethods.report(method?.name ?? '', {
        stage: 'admission_refused',
        reason: 'method_not_found',
        ...(method ? { method: method.name } : {})
      })
      if (callerScope.paused) {
        const data = botTeamPausedRefusal(runtime, callerScope.botId)
        return reject(errorResponse(rawRequest.id, meta, 'forbidden', denial, data))
      }
      if (callerScope.member && teammateMethodClass(rawRequest.method) !== 'refused') {
        const { message, data } = botMemberRefusal(runtime, callerScope.botId)
        return reject(errorResponse(rawRequest.id, meta, 'forbidden', message, data))
      }
    }
    return reject(errorResponse(rawRequest.id, meta, 'forbidden', denial))
  }
  if (!method) {
    return reject(
      errorResponse(rawRequest.id, meta, 'method_not_found', `Unknown method: ${rawRequest.method}`)
    )
  }
  const sourceFence = runtimeSourceFence(rawRequest, meta)
  if (sourceFence) {
    return reject(sourceFence)
  }
  const managedFence = managedAuthRpcFence(rawRequest, meta)
  if (managedFence) {
    return reject(managedFence)
  }
  const migrationFence = orchestrationMigrationFence(rawRequest, meta)
  if (migrationFence) {
    return reject(migrationFence)
  }

  let peer: ReturnType<typeof admitOrchestrationPeerCall>
  try {
    peer = admitOrchestrationPeerCall(runtime, rawRequest, method, options)
  } catch (error) {
    return reject(mapDispatcherError(rawRequest, meta, error))
  }

  const admitResolved = ({ request, caller }: ResolvedOrchestrationRequest) => {
    const parsedParams = parseRpcRequestParams(request, method, meta)
    if (parsedParams.error) {
      return reject(parsedParams.error)
    }
    if (!isTransportSupported(method)) {
      return reject(
        errorResponse(
          request.id,
          meta,
          'method_not_supported',
          `Method ${request.method} requires a streaming transport`
        )
      )
    }
    const admitted = { method, request, caller, params: parsedParams.value }
    if (callerScope.kind !== 'bot-share') {
      const refuses = memberTurnRefuses(
        runtime,
        method.name,
        admitted.params,
        request.orchestrationCompatibilityEvidence?.agentSessionId ?? request.memberCheckChat,
        options,
        request.orchestrationCompatibilityEvidence
      )
      // Names nobody: the bot may repeat it where people outside the team read.
      const data = { reason: BOT_MEMBER_REFUSED, admins: [] }
      const refusal =
        method.name === 'bots.memory.forget'
          ? `${botMemberRefusalText([])} Ask for it with \`orca bot change memory --old '<its line>' --title '<2 to 4 words>' --why '<who wants it and what for>'\`.`
          : botMemberRefusalText([])
      return refuses
        ? refuses.then((refused) =>
            refused ? reject(errorResponse(request.id, meta, 'forbidden', refusal, data)) : admitted
          )
        : admitted
    }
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
        : admitTeammateCall(context, callerScope, admitted)
      return answered.then(
        (answer) => {
          if (!('refusal' in answer)) {
            return answersOwnList
              ? { ...answer, method: withOwnTabList(answer.method, runtime, ownList ?? null) }
              : answer
          }
          reportAgentShareFailure({ stage: 'admission_refused', reason: answer.refusal })
          if (answer.refusal === 'member_refused') {
            const { message, data } = botMemberRefusal(runtime, callerScope.botId)
            return reject(errorResponse(request.id, meta, 'forbidden', message, data))
          }
          if (answer.refusal === 'owner_connects') {
            const message = 'Only the bot’s owner can connect this app.'
            return reject(errorResponse(request.id, meta, 'forbidden', message))
          }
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
        ? import('../../../bots/team-share/teammate-home-first')
            .then(({ teammateHomeFirst }) => teammateHomeFirst(runtime, callerScope))
            .then(() => admitTeammate(undefined, false))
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
    return runtime.parts.tabs.callerTabLists
      .browserListOf(target, callerScope)
      .then(async (ownList) => {
        // Resolve copied tab aliases before the host-window fence so they cannot bypass client-page ownership checks.
        const resolvedPage =
          rawPage && !getRuntimeBrowserPageRegistry(runtime).getPage(rawPage)
            ? await runtime.parts.browser.browserRpcRouting.resolvePageReference(
                rawPage,
                target.worktree
              )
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
  if (peer) {
    return admitResolved(peer)
  }
  // Resolve once before parse and unary/streaming branching so both see the same caller.
  const callerField = method.orchestrationAccess?.caller
  if (needsOrchestrationCallerResolution(rawRequest, callerField)) {
    return resolveOrchestrationSessionCaller(runtime, rawRequest, options, callerField).then(
      admitResolved,
      (error) => reject(mapDispatcherError(rawRequest, meta, error))
    )
  }
  const identityRestore = waitForRestoredWorkerCallerIdentity(runtime, rawRequest, callerField, [
    options?.signal,
    options?.connectionSignal
  ])
  return identityRestore
    ? identityRestore.then(
        () => admitResolved({ request: rawRequest }),
        (error) => reject(mapDispatcherError(rawRequest, meta, error))
      )
    : admitResolved({ request: rawRequest })
}
