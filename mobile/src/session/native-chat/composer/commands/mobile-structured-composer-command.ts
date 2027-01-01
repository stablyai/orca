import { selectAgentSessionCurrentRequests } from '#shared/agent-session/requests/agent-session-current-requests'
import { pendingPromptsAllUnanswerableHere } from '#shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { runningStructuredAgentSessionTurnId } from '#shared/agent-session/view/structured-agent-session-live-turn'
import { structuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'
import { mobileStructuredAgentSessionWorking } from '../../agent-session/mobile-structured-agent-session-working'
import {
  actionableStructuredApproval,
  actionableStructuredQuestion
} from '../../input/prompts/mobile-structured-actionable-prompt'
import {
  agentSessionConversationCommandFields,
  type AgentSessionConversationCommand
} from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionVisibleFailureFacts } from '#shared/agent-session/failures/agent-session-visible-failures'
import {
  dispatchStructuredAgentSessionComposerCommand,
  isStructuredAgentSessionHostCommand,
  type StructuredAgentSessionCommandRefusalCause,
  type StructuredAgentSessionComposerOptions
} from '#shared/agent-session/view/structured-agent-session-composer'
import {
  conversationCommandReply,
  heldConversationCommandParts,
  structuredConversationCommandHold
} from '#shared/native-chat/input/commands/structured-conversation-command-hold'
import { mobileAgentSessionWriteNoticeText } from '../../agent-session/agent-session-write-notice-copy'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { translate } from '../../../../i18n/mobile-i18n'
import { sayMobileAgentSessionFailure } from '../../agent-session/agent-session-failure-copy'
import { hostCopyMessageText } from '../../host-copy-text'
import type { MobileNativeChatSendOutcome } from '../delivery/mobile-native-chat-send'
import { requestStructuredAgentSessionMutation } from '../../agent-session/mobile-structured-agent-session-rpc'
import { structuredAgentSessionCommandWriteRefusalCause } from '#shared/agent-session/failures/structured-agent-session-command-refusal-cause'
import type { MobileNativeChatSendErrorReporter } from '../delivery/use-mobile-native-chat-send-error'

/** What the phone shows at keypress that holds a command; `background` also counts the strip mid-turn. */
type MobileStructuredCommandHolds = Readonly<
  Record<Exclude<StructuredAgentSessionCommandRefusalCause, 'retry'>, boolean> & {
    backgroundTasksRunning: boolean
  }
>

export function mobileStructuredCommandHolds(
  state: StructuredAgentSessionState,
  queueSendsNext: boolean,
  sending: boolean
): MobileStructuredCommandHolds {
  const turnId = runningStructuredAgentSessionTurnId(state)
  const tasks = structuredSessionBackgroundTasksView(state.backgroundTasks, turnId)
  return {
    working: mobileStructuredAgentSessionWorking(state) || queueSendsNext,
    prompt: Boolean(actionableStructuredApproval(state) || actionableStructuredQuestion(state)),
    background: tasks.show || tasks.isMonitoring,
    backgroundTasksRunning: tasks.isMonitoring,
    sending
  }
}

export function mobileStructuredCommandWaitsInLine(
  state: StructuredAgentSessionState,
  command: AgentSessionConversationCommand,
  commandsWait: boolean
): boolean {
  return (
    command === 'compact' &&
    commandsWait &&
    !pendingPromptsAllUnanswerableHere(selectAgentSessionCurrentRequests(state))
  )
}

export async function dispatchMobileStructuredCommand(input: {
  text: string
  hasAttachments: boolean
  client: RpcClient
  sessionId: string
  fence: number
  pending: { current: boolean }
  controller: StructuredAgentSessionComposerOptions
  agentName?: string
  holds: () => MobileStructuredCommandHolds
  /** What the chat's loaded start-failure rows state, read when the reply lands. */
  startFailures: () => readonly AgentSessionFailureFact[]
  // Queued commands are held by the host; client work must not refuse them first.
  waitsInLine: (command: AgentSessionConversationCommand) => boolean
  /** `refusedWhile`: what the phone showed the refused command waiting on. */
  onError: MobileNativeChatSendErrorReporter
  /** Called as a /clear goes out; the returned restore runs unless the host accepts it. */
  onClearSent?: () => () => void
  timeoutMs: number
  /** The chat's computer's shared update line, for a refusal only an update fixes. */
  hostUpdate?: string
  requireConfirmed?: boolean
}): Promise<MobileNativeChatSendOutcome | null> {
  if (
    !isStructuredAgentSessionHostCommand(
      input.text,
      input.controller.changeThreadGoal !== undefined,
      input.controller.agent,
      input.controller.snapshot,
      input.controller.openMcpPanel !== undefined,
      input.controller
    )
  ) {
    return input.pending.current ? 'rejected' : null
  }
  if (input.hasAttachments) {
    input.onError(
      translate(
        'session.structuredComposerCommand.removeAttachments',
        'Remove attachments before using a chat-session command.'
      )
    )
    return 'rejected'
  }
  let unknown = false
  const controller: StructuredAgentSessionComposerOptions = {
    ...input.controller,
    runConversationCommand: async (command, instructions) => {
      const held = (hold: Parameters<typeof heldConversationCommandParts>[1]) =>
        mobileAgentSessionWriteNoticeText(heldConversationCommandParts(command, hold), translate)
      // A command on its way is the agent's work in flight.
      if (input.pending.current) {
        return { accepted: false, error: held('working') }
      }
      const shown = input.holds()
      const waitsInLine = input.waitsInLine(command)
      const hold = structuredConversationCommandHold({
        command,
        waitsInLine,
        agentWorking: shown.working,
        promptPending: shown.prompt,
        backgroundTasksRunning: shown.backgroundTasksRunning,
        sendPending: shown.sending
      })
      // The message ahead is still sending; nothing is armed.
      if (hold === 'ahead') {
        return { accepted: false, error: null }
      }
      if (hold !== null) {
        return {
          accepted: false,
          error: held(hold),
          ...(shown[hold] ? { refusedWhile: hold } : {})
        }
      }
      input.pending.current = true
      const restoreClear = command === 'clear' ? input.onClearSent?.() : undefined
      let accepted = false
      try {
        const result = await requestStructuredAgentSessionMutation({
          client: input.client,
          sessionId: input.sessionId,
          expectedRuntimeFence: input.fence,
          method: 'agentSession.conversationCommand',
          fingerprintMethod: 'agentSession.conversationCommand',
          fields: agentSessionConversationCommandFields(command, {
            instructions,
            delivery: waitsInLine ? 'queue-if-active' : undefined
          }),
          timeoutMs: Math.max(input.timeoutMs, 195_000),
          ...(input.hostUpdate ? { hostUpdate: input.hostUpdate } : {})
        })
        if (
          result.status === 'unknown' ||
          (result.status === 'accepted' && result.value.state === 'unknown')
        ) {
          unknown = true
          return {
            accepted: false,
            error: translate(
              'session.structuredComposerCommand.operationUnconfirmed',
              'Conversation operation was not confirmed.'
            )
          }
        }
        // A refusal names its cause only when the phone showed it, as on desktop.
        const refusedWhile = (cause: StructuredAgentSessionCommandRefusalCause | undefined) =>
          cause !== undefined && cause !== 'retry' && shown[cause] ? { refusedWhile: cause } : {}
        if (result.status !== 'accepted') {
          return {
            accepted: false,
            error: result.message,
            ...(result.status === 'refused'
              ? refusedWhile(structuredAgentSessionCommandWriteRefusalCause(result.failure))
              : {})
          }
        }
        const reply = conversationCommandReply(result.value, {
          agentName: input.agentName,
          startFailures: input.startFailures(),
          say: sayMobileAgentSessionFailure
        })
        accepted = reply.accepted
        return {
          accepted: reply.accepted,
          error: reply.error && hostCopyMessageText(reply.error),
          ...(reply.error ? refusedWhile(reply.cause) : {})
        }
      } finally {
        input.pending.current = false
        if (!accepted) {
          restoreClear?.()
        }
      }
    }
  }
  const outcome = await dispatchStructuredAgentSessionComposerCommand(
    input.text,
    controller,
    undefined,
    input.requireConfirmed
      ? {
          requireConfirmed: true,
          onUnconfirmed: () =>
            input.onError(mobileAgentSessionWriteNoticeText(['outcomeUnknown'], translate))
        }
      : undefined
  )
  if (outcome.error) {
    input.onError(
      outcome.error,
      outcome.refusedWhile ? { refusedWhile: outcome.refusedWhile } : undefined
    )
  }
  return unknown ? 'unknown' : outcome.accepted ? 'accepted' : 'rejected'
}

export type MobileStructuredCommandDispatcher = (
  text: string,
  hasAttachments: boolean,
  fence: number,
  timeoutMs: number,
  requireConfirmed?: boolean
) => Promise<MobileNativeChatSendOutcome | null>

export function createMobileStructuredCommandDispatcher(args: {
  client: RpcClient
  sessionId: string
  stateRef: { readonly current: StructuredAgentSessionState }
  queueSendsNext: boolean
  commandsWait: boolean
  commandPending: { current: boolean }
  sendsOut: { sending: () => boolean }
  controller: StructuredAgentSessionComposerOptions
  agentName?: string
  onError: MobileNativeChatSendErrorReporter
  onClearSent?: () => () => void
  hostUpdate?: string
}): MobileStructuredCommandDispatcher {
  return (text, hasAttachments, fence, timeoutMs, requireConfirmed) =>
    dispatchMobileStructuredCommand({
      text,
      hasAttachments,
      client: args.client,
      sessionId: args.sessionId,
      fence,
      pending: args.commandPending,
      controller: args.controller,
      agentName: args.agentName,
      holds: () =>
        mobileStructuredCommandHolds(
          args.stateRef.current,
          args.queueSendsNext,
          args.sendsOut.sending()
        ),
      startFailures: () => agentSessionVisibleFailureFacts(args.stateRef.current.items),
      waitsInLine: (command) =>
        mobileStructuredCommandWaitsInLine(args.stateRef.current, command, args.commandsWait),
      onError: args.onError,
      onClearSent: args.onClearSent,
      timeoutMs,
      hostUpdate: args.hostUpdate,
      ...(requireConfirmed ? { requireConfirmed } : {})
    })
}
