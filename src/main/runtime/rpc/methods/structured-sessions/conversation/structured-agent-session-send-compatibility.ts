import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { runtimeBotChats } from '../../../../../bots/chats/bot-chat-session'
import { sessionHandoffPending } from '../../../../../bots/workspaces/bot-home-replacement-finalization'
import {
  AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY,
  AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../../../shared/agent-session/requests/agent-session-current-requests-capability'
import { agentSessionSendSubmission } from '../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../../../../../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import type { RpcContext } from '../../../core'
import {
  requireStructuredAgentAudience,
  requireStructuredSessionHost,
  structuredSendCallerFor
} from '../creation/structured-agent-session-gate'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { readsQueuedImageCards } from '../attachments/structured-agent-session-queued-image-capability'
import { assertConfinedTeammateImageBlocks } from '../attachments/confined-teammate-attachment-admission'
import { recordMobileChatSend } from '../../../../../telemetry/mobile-client-telemetry'
import { pausedBotOfChat } from '../../../../../bots/chats/bot-paused-mail'
import { typedByOf } from '../../../callers/rpc-caller-typed-by'
import {
  desktopBrowserBridgeRequesterPeerKey,
  noteDesktopBrowserBridgeInputRequester
} from '../../../../desktop-browser-bridge/desktop-browser-bridge-requester'
import { requirePersonInteractionCaller } from '../../../callers/require-person-caller'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

/** A send this host recorded replays its answer in `host.send`; the pending-handoff fence only stops first runs. */
async function sendReceiptRecorded(
  store: Pick<StructuredAgentSessionHost['deps']['store'], 'readCommandReceipt'>,
  operationId: string,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    const read = await store.readCommandReceipt(
      { kind: 'global' },
      operationId,
      signal ? { signal } : undefined
    )
    return read.verdict !== 'absent'
  } catch {
    return false
  }
}

/** Older clients wait past acceptance until handoff/rejection because they cannot show later failure.
 * Command-queued replies avoid request timeout; clients predating pending replies still wait for provider response. */
export async function sendStructuredAgentSessionForClient(
  params: Parameters<StructuredAgentSessionHost['send']>[1] & {
    targetSelection?: { agent: string; permissionMode?: string }
  },
  context: RpcContext
): Promise<RpcResultByMethod['agentSession.send']> {
  if (params.envelope.sessionId.startsWith('bot-group-')) {
    throw new Error('Send through the group conversation to preserve its audience and provenance.')
  }
  if (params.targetSelection?.permissionMode !== undefined) {
    requirePersonInteractionCaller(context, 'change agent session permission mode')
  }
  const host = requireStructuredSessionHost(context, params.envelope.sessionId)
  // A pick names the agent the chat will run next, so this client must be able to use it.
  if (params.targetSelection && isAgentSessionProviderSwitchReleased()) {
    requireStructuredAgentAudience(context, params.targetSelection.agent)
  }
  await assertConfinedTeammateImageBlocks(context, params.body.blocks)
  const bot = botOfSession(context.runtime.parts.bots.records, params.envelope.sessionId, host)
  if (
    bot &&
    !(await sendReceiptRecorded(host.deps.store, params.envelope.clientOperationId, context.signal))
  ) {
    // A person's send heals a pending handoff like the delivery paths do; if it still is unfinished,
    // refuse definitely so the composer keeps the text instead of reading the throw as uncertain.
    await runtimeBotChats(context.runtime).resumePendingHandoff(bot.id, params.envelope.sessionId)
    const fresh = botOfSession(context.runtime.parts.bots.records, params.envelope.sessionId, host)
    if (fresh && sessionHandoffPending(fresh, params.envelope.sessionId)) {
      return {
        ok: false,
        refusal: {
          code: 'agent_session_conflict',
          message:
            'This Home Chat is still finishing its handoff. Your message was not sent; try again in a moment.'
        }
      }
    }
  }
  // What a person writes here ends the bot's move, as what comes from outside does.
  const { departures } = context.runtime.parts.bots.records
  if (departures.leaving().size > 0) {
    const leavingBot = pausedBotOfChat(context.runtime, params.envelope.sessionId)
    void (
      leavingBot &&
      departures.leaving().has(leavingBot.id) &&
      departures.turnsAway(leavingBot.id)
    )
  }
  // Person provenance lets undelivered text recover as an ordinary queued card.
  const typedBy = typedByOf(context)
  const result = await host.send(structuredSendCallerFor(context), {
    ...params,
    body: { ...params.body, ...(typedBy ? { typedBy } : {}) },
    userSend: true,
    queuedImageCards: readsQueuedImageCards(context)
  })
  recordMobileChatSend(
    context.clientKind,
    host.reads.sessionAgent(params.envelope.sessionId),
    result
  )
  if (result.ok && !result.replayed) {
    noteDesktopBrowserBridgeInputRequester(
      context.runtime,
      { kind: 'session', id: params.envelope.sessionId },
      desktopBrowserBridgeRequesterPeerKey(context)
    )
  }
  const capabilities = context.clientCapabilities ?? []
  if (
    !result.ok ||
    // Queue receipts replay unchanged, including to older clients.
    agentSessionSendSubmission(result.value)?.dispatchState !== 'pending' ||
    context.clientKind === undefined ||
    capabilities.includes(AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY) ||
    // Phones advertising current requests (0.0.57+) draw a later rejection in place.
    (context.clientKind === 'mobile' &&
      capabilities.includes(AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY))
  ) {
    return result
  }
  // The start that used to run before the reply now runs after acceptance, so both waits cover it.
  const settled = await host.waitForSendSettlement(
    params.envelope.sessionId,
    result.value.clientMessageId,
    {
      until: capabilities.includes(AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY)
        ? 'handed-over-or-behind-command'
        : 'answered',
      budgetMs: STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      ...(context.signal ? { signal: context.signal } : {})
    }
  )
  return settled ? { ...result, ...settled } : result
}
