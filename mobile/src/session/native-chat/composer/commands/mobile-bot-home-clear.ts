import { latestAgentSessionContextClearSequence } from '#shared/agent-session/conversation-context/agent-session-context-clear'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { isOwnBotHome } from '#shared/bots/chats/bot-home-of'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { Bot } from '#shared/bot-types'
import { translate, type Translate } from '../../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { STRUCTURED_SEND_TIMEOUT_MS } from '../../agent-session/mobile-structured-agent-session-rpc'
import type { MobileNativeChatSendOutcome } from '../delivery/mobile-native-chat-send'
import type { MobileNativeChatSendErrorReporter } from '../delivery/use-mobile-native-chat-send-error'
import type { MobileStructuredCommandDispatcher } from './mobile-structured-composer-command'

type MobileBotHomeClearDisabledReason =
  | 'clearing'
  | 'offline'
  | 'paused'
  | 'loading'
  | 'unsupported'
  | 'background'
  | 'prompt'
  | 'working'
  | 'sending'
  | 'empty'

export type MobileBotHomeClearState =
  | { visible: false; disabled: true; busy: false; disabledReason: null }
  | {
      visible: true
      disabled: boolean
      busy: boolean
      disabledReason: MobileBotHomeClearDisabledReason | null
    }

export type MobileBotHomeClearHolds = {
  working: boolean
  prompt: boolean
  backgroundTasksRunning: boolean
  sending: boolean
  rewindInFlight?: boolean
}

export function buildMobileStructuredClearHolds(input: {
  working: boolean
  promptPending: boolean
  backgroundTasksRunning: boolean
  isSending: boolean
  rewindInFlight: boolean
}): MobileBotHomeClearHolds {
  return {
    working: input.working,
    prompt: input.promptPending,
    backgroundTasksRunning: input.backgroundTasksRunning,
    sending: input.isSending,
    rewindInFlight: input.rewindInFlight
  }
}

export function resolveMobileBotHomeClearConfirmSessionId(input: {
  confirmingSessionId: string | null
  activeSessionId: string | null
  state: MobileBotHomeClearState
  botPaused?: boolean
}): string | null {
  if (
    input.confirmingSessionId === null ||
    input.activeSessionId === null ||
    input.confirmingSessionId !== input.activeSessionId ||
    !input.state.visible ||
    input.state.disabledReason === 'paused' ||
    input.botPaused === true
  ) {
    return null
  }
  return input.confirmingSessionId
}

export function canConfirmMobileBotHomeClear(
  state: MobileBotHomeClearState,
  botPaused = false
): boolean {
  return state.visible && state.disabledReason !== 'paused' && !botPaused
}

type MobileBotHomeClearStateInput = {
  routeBot: Pick<Bot, 'chatSessionId' | 'paused'> | null
  tab: { type: string; sessionId?: string } | null
  showNativeChat: boolean
  connected: boolean
  hasClient: boolean
  ready: boolean
  supportsClear: boolean
  hasConversation: boolean
  inFlight: boolean
  clearing: boolean
  holds: MobileBotHomeClearHolds
}

const HIDDEN_STATE: MobileBotHomeClearState = {
  visible: false,
  disabled: true,
  busy: false,
  disabledReason: null
}

/** True only for the viewer's own Bot Home Chat (not side chats, group rooms, or workspace chats). */
export function isMobileBotHomeChatTab(input: {
  routeBot: Pick<Bot, 'chatSessionId'> | null
  tab: { type: string; sessionId?: string } | null
  showNativeChat?: boolean
}): boolean {
  if (input.showNativeChat === false) {
    return false
  }
  const { routeBot, tab } = input
  if (!routeBot || !tab || tab.type !== 'agent-session' || !tab.sessionId) {
    return false
  }
  return isOwnBotHome(routeBot, tab.sessionId) && !isBotGroupMemberSession(tab.sessionId)
}

/** True when any conversation content exists after the latest /clear divider. */
export function hasClearableBotHomeConversation(
  items: readonly Pick<AgentJournalRenderItem, 'sequence' | 'body'>[],
  submissions: readonly Pick<AgentJournalSubmission, 'acceptedSequence'>[] = [],
  hasOlder = false
): boolean {
  const latestClear = latestAgentSessionContextClearSequence(items)
  if (latestClear > 0) {
    return (
      items.some((item) => item.sequence > latestClear) ||
      submissions.some((submission) => (submission.acceptedSequence ?? 0) > latestClear)
    )
  }
  return items.length > 0 || submissions.length > 0 || hasOlder
}

export function resolveMobileBotHomeClearState(
  input: MobileBotHomeClearStateInput
): MobileBotHomeClearState {
  if (!isMobileBotHomeChatTab(input)) {
    return HIDDEN_STATE
  }
  if (input.inFlight || input.clearing) {
    return { visible: true, disabled: true, busy: true, disabledReason: 'clearing' }
  }
  if (!input.connected || !input.hasClient) {
    return { visible: true, disabled: true, busy: false, disabledReason: 'offline' }
  }
  if (input.routeBot?.paused === true) {
    return { visible: true, disabled: true, busy: false, disabledReason: 'paused' }
  }
  if (!input.ready) {
    return { visible: true, disabled: true, busy: false, disabledReason: 'loading' }
  }
  if (!input.supportsClear) {
    return { visible: true, disabled: true, busy: false, disabledReason: 'unsupported' }
  }
  if (input.holds.rewindInFlight || input.holds.backgroundTasksRunning) {
    return { visible: true, disabled: true, busy: false, disabledReason: 'background' }
  }
  if (input.holds.prompt) {
    return { visible: true, disabled: true, busy: false, disabledReason: 'prompt' }
  }
  if (input.holds.working) {
    return { visible: true, disabled: true, busy: false, disabledReason: 'working' }
  }
  if (input.holds.sending) {
    return { visible: true, disabled: true, busy: false, disabledReason: 'sending' }
  }
  if (!input.hasConversation) {
    return { visible: true, disabled: true, busy: false, disabledReason: 'empty' }
  }
  return { visible: true, disabled: false, busy: false, disabledReason: null }
}

export function mobileBotHomeClearDisabledHint(
  reason: MobileBotHomeClearDisabledReason | null,
  t: Translate
): string | undefined {
  switch (reason) {
    case null:
      return undefined
    case 'clearing':
      return t('session.botHomeClear.hintClearing', 'Clearing conversation…')
    case 'offline':
      return t('session.botHomeClear.hintOffline', 'Connect to clear this conversation')
    case 'paused':
      return t('session.botHomeClear.hintPaused', 'Resume this bot to clear')
    case 'loading':
      return t('session.botHomeClear.hintLoading', 'Wait for the conversation to load')
    case 'unsupported':
      return t('session.botHomeClear.hintUnsupported', 'Not supported for this chat')
    case 'background':
      return t('session.botHomeClear.hintBackground', 'Wait for background tasks to finish')
    case 'prompt':
      return t('session.botHomeClear.hintPrompt', 'Answer the open prompt first')
    case 'working':
      return t('session.botHomeClear.hintWorking', 'Wait for the current turn to finish')
    case 'sending':
      return t('session.botHomeClear.hintSending', 'Wait for your message to send')
    case 'empty':
      return t('session.botHomeClear.hintEmpty', 'Conversation is already clear')
  }
}

/** Runs `/clear` through the shared structured command dispatcher with single-flight protection. */
export async function runSingleFlightMobileBotHomeClear(input: {
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  fence: number | null
  inFlightRef: { current: boolean }
  onInFlightChange: (active: boolean) => void
  admitsSend: () => boolean
  onError: MobileNativeChatSendErrorReporter
  dispatchCommand: MobileStructuredCommandDispatcher
}): Promise<MobileNativeChatSendOutcome> {
  if (input.inFlightRef.current) {
    return 'rejected'
  }
  if (!input.admitsSend()) {
    return 'rejected'
  }
  if (!input.client || !input.sessionId || !input.enabled || input.fence === null) {
    const connected = input.client?.getState() === 'connected'
    input.onError(
      connected
        ? translate('session.structuredSendDelivery.messageNotSent', 'Message not sent')
        : translate('chat.sendError.notSentDisconnected', 'Message not sent (disconnected)')
    )
    return 'rejected'
  }
  input.inFlightRef.current = true
  input.onInFlightChange(true)
  try {
    const outcome = await input.dispatchCommand(
      '/clear',
      false,
      input.fence,
      STRUCTURED_SEND_TIMEOUT_MS
    )
    return outcome ?? 'rejected'
  } catch {
    input.onError(translate('session.structuredSendDelivery.messageNotSent', 'Message not sent'))
    return 'rejected'
  } finally {
    input.inFlightRef.current = false
    input.onInFlightChange(false)
  }
}
