import type { DispatchCreator } from '../../../../orchestration/db/dispatch-depth'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { orchestrationCallerIdentity } from './run-scope'
import {
  currentChat,
  runtimeChatHost
} from '../../../../../external-conversations/external-conversation-chat'
import { orchestrationMailNotice } from '../../../../../../shared/agent-session/journal/agent-session-message-source'

/** Use runtime-attested pane/incarnation for nesting identity; remote attachment matching requires the exact process and params are untrusted. */
export function resolveDispatchCreator(
  runtime: OrcaRuntimeService,
  callerHandle: string | undefined,
  callerSession: OrchestrationEntryCaller | undefined,
  continuation = false
): DispatchCreator {
  if (!callerHandle) {
    // No declared caller resolves no parent; retain legacy Run-binding depth zero.
    return { kind: 'system' }
  }
  const caller = orchestrationCallerIdentity(runtime, {
    handle: callerHandle,
    session: callerSession,
    paneKey: null
  })
  // A chat's workers report where the turn that started them came from.
  const source = dispatchTurnSource(
    runtime,
    sessionCallerOf(callerSession)?.sessionId,
    continuation
  )
  const turnSource = source === undefined ? {} : { turnSource: source }
  if (caller.terminalHandle === null) {
    // A handle-less session: its Orca session id is its whole identity.
    return caller.orcaSessionId
      ? { kind: 'session', orcaSessionId: caller.orcaSessionId, ...turnSource }
      : { kind: 'system' }
  }
  const authority = runtime.getOrchestrationDispatchAuthority?.(caller.terminalHandle)
  return {
    kind: 'terminal',
    handle: caller.terminalHandle,
    paneKey:
      authority?.paneKey ??
      caller.paneKey ??
      runtime.getTerminalPaneKey(caller.terminalHandle) ??
      undefined,
    processIncarnation: authority?.processIncarnation ?? undefined,
    ...(caller.orcaSessionId ? { orcaSessionId: caller.orcaSessionId } : {}),
    ...turnSource
  }
}

function dispatchTurnSource(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined,
  continuation: boolean
) {
  if (!sessionId) {
    return continuation ? ('orca' as const) : undefined
  }
  const seam = runtime.getExternalConversationSeam()
  if (!seam && !continuation) {
    return undefined
  }
  const chats = runtimeChatHost(runtime)
  const opener = currentChat(chats)?.publishedWork?.(sessionId, true)?.activeTurnOpener
  const source = seam?.conversationTurnSource(chats, sessionId, () => opener)
  if (source || !continuation) {
    return source
  }
  const body = opener?.body
  const automatic =
    body?.kind === 'message' &&
    body.role === 'user' &&
    (body.origin === 'automation-run' || orchestrationMailNotice(body.from) !== null)
  return automatic ? undefined : ('orca' as const)
}

/** An automatic wake may continue a prior report route. Private or unverified turns cannot. */
export function workerDispatchCreator(
  runtime: OrcaRuntimeService,
  params: { from?: string; retryOf?: string },
  caller: OrchestrationEntryCaller | undefined,
  followUp = false
): DispatchCreator {
  return resolveDispatchCreator(runtime, params.from, caller, Boolean(followUp || params.retryOf))
}
