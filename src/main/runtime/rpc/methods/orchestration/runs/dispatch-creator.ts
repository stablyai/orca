import type { DispatchCreator } from '../../../../orchestration/db/dispatch-depth'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { RpcCallerScope } from '../../../callers/rpc-caller-scope'
import { dispatchStarterOf } from '../../../../../bots/team-share/dispatch-starter'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { orchestrationCallerIdentity } from './run-scope'
import { runtimeChatHost } from '../../../../../external-conversations/external-conversation-chat'

/** The creator a new Dispatch or coordinator Run is made from, with whose work it is
 *  (`dispatchStarterOf`), stamped on the row once: the one place a Run's starter is decided. */
export function startingDispatchCreator(
  runtime: OrcaRuntimeService,
  callerHandle: string | undefined,
  callerSession: OrchestrationEntryCaller | undefined,
  callerScope: RpcCallerScope | undefined,
  /** `startedWorkIsFor` the calling turn. */
  startedFor?: readonly BotRequestAsker[]
): DispatchCreator {
  const creator = resolveDispatchCreator(runtime, callerHandle, callerSession, startedFor)
  return {
    ...creator,
    starter: dispatchStarterOf(runtime, runtime.parts.bots.records.list(), creator, callerScope),
    ...(startedFor ? { startedFor } : {})
  }
}

/** Use runtime-attested pane/incarnation for nesting identity; remote attachment matching requires the exact process and params are untrusted. */
export function resolveDispatchCreator(
  runtime: OrcaRuntimeService,
  callerHandle: string | undefined,
  callerSession: OrchestrationEntryCaller | undefined,
  startedFor?: readonly BotRequestAsker[]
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
  const chatSession = sessionCallerOf(callerSession)
  const seam = runtime.parts.bots.getExternalConversationSeam()
  const chats = runtimeChatHost(runtime)
  const fromConversation = Boolean(
    chatSession && seam?.conversationTurn(chats, chatSession.sessionId)
  )
  const answerDeliveryId = fromConversation
    ? seam?.turnAnswerDeliveryId?.(chats, chatSession!.sessionId, startedFor)
    : undefined
  const turnSource = fromConversation
    ? { turnSource: 'connector' as const, ...(answerDeliveryId ? { answerDeliveryId } : {}) }
    : {}
  if (caller.terminalHandle === null) {
    // A handle-less session: its Orca session id is its whole identity.
    return caller.orcaSessionId
      ? { kind: 'session', orcaSessionId: caller.orcaSessionId, ...turnSource }
      : { kind: 'system' }
  }
  const authority = runtime.parts.orchestration.getOrchestrationDispatchAuthority(
    caller.terminalHandle
  )
  return {
    kind: 'terminal',
    handle: caller.terminalHandle,
    paneKey:
      authority?.paneKey ??
      caller.paneKey ??
      runtime.parts.records.getTerminalPaneKey(caller.terminalHandle) ??
      undefined,
    processIncarnation: authority?.processIncarnation ?? undefined,
    ...(caller.orcaSessionId ? { orcaSessionId: caller.orcaSessionId } : {}),
    ...turnSource
  }
}
