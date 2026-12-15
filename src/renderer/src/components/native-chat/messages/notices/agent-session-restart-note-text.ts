// The host journals restart notes in English, so chats saved earlier and older servers carry the same text.

import type { Translate } from '@/i18n/use-translate'
import { quotedProviderDetail } from '../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import type { AgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import { sayAgentSessionFailureTranslated } from './agent-session-failure-words-text'
import {
  AGENT_SESSION_RESTART_CONTINUATION_ASKED_NOTE as ASKED,
  AGENT_SESSION_RESTART_CONTINUATION_NOTE as CONTINUED,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE as REFUSED,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE as UNCONFIRMED,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE as NOT_CONNECTED
} from '../../../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'

const WORDS = new Map<string, (t: Translate) => string>([
  [ASKED, (t) => t('components.native-chat.notices.restartContinueAsked', ASKED)],
  [CONTINUED, (t) => t('components.native-chat.notices.restartContinued', CONTINUED)],
  [REFUSED, (t) => t('components.native-chat.notices.restartContinueRefused', REFUSED)],
  [UNCONFIRMED, (t) => t('components.native-chat.notices.restartContinueUnconfirmed', UNCONFIRMED)],
  [NOT_CONNECTED, (t) => t('components.native-chat.notices.restartNotConnected', NOT_CONNECTED)]
])

/** The restart note in the UI language, or undefined for any other host text. */
export function agentSessionRestartNoteText(text: string, t: Translate): string | undefined {
  return WORDS.get(text)?.(t)
}

/** A restart row's Details: the failed start's cause ahead of its raw detail. */
export function agentSessionRestartFailureDetail(
  text: string,
  failure: AgentSessionFailureFact | undefined,
  detail: string | undefined,
  agentName: string | undefined
): string | undefined {
  if (!failure || !WORDS.has(text)) {
    return detail
  }
  const cause = agentSessionFailureSentence(
    failure,
    'row',
    { agentName, retryControl: true },
    sayAgentSessionFailureTranslated
  )
  // A cause that quotes the provider's words already says them.
  return detail && !cause.includes(quotedProviderDetail(detail)) ? `${cause}\n\n${detail}` : cause
}
