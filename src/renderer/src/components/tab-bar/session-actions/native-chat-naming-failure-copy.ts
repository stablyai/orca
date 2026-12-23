import { translate } from '@/i18n/i18n'
import {
  CHAT_NAMING_FAILURE_COPY as EN,
  type ChatNamingFailureCode
} from '../../../../../shared/text-generation/chat-naming-failure-copy'
import type { AgentSessionNamingError } from '../../../../../shared/agent-session/agent-session-wire'

const COPY: Record<ChatNamingFailureCode, () => string> = {
  noName: () => translate('tabHoverCard.namingFailure.errors.noName', EN.noName),
  chatNameEmptyAfterSanitization: () =>
    translate(
      'tabHoverCard.namingFailure.errors.chatNameEmptyAfterSanitization',
      EN.chatNameEmptyAfterSanitization
    ),
  agentNotRun: () => translate('tabHoverCard.namingFailure.errors.agentNotRun', EN.agentNotRun),
  noAgentAvailable: () =>
    translate('tabHoverCard.namingFailure.errors.noAgentAvailable', EN.noAgentAvailable),
  grokFailed: () => translate('tabHoverCard.namingFailure.errors.grokFailed', EN.grokFailed),
  antigravityFailed: () =>
    translate('tabHoverCard.namingFailure.errors.antigravityFailed', EN.antigravityFailed)
}

function isChatNamingFailureCode(code: unknown): code is ChatNamingFailureCode {
  return typeof code === 'string' && Object.hasOwn(COPY, code)
}

/** Uncoded (agent output, older host) or unknown codes show the host's English message. */
export function nativeChatNamingErrorText(error: AgentSessionNamingError): string {
  return isChatNamingFailureCode(error.messageCode) ? COPY[error.messageCode]() : error.message
}
