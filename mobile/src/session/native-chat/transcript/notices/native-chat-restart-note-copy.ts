// The host journals restart notes in English, so chats saved earlier and older servers carry the same text.

import {
  AGENT_SESSION_RESTART_CONTINUATION_ASKED_NOTE as ASKED,
  AGENT_SESSION_RESTART_CONTINUATION_NOTE as CONTINUED,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE as REFUSED,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE as UNCONFIRMED,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE as NOT_CONNECTED
} from '../../../../../../src/shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { quotedProviderDetail } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-quoted-detail'
import type { AgentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-words'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { mobileAgentSessionFailureSay } from '../../agent-session/agent-session-failure-copy'

const WORDS = new Map<string, (t: Translate) => string>([
  [ASKED, (t) => t('chat.restartNote.asked', ASKED)],
  [CONTINUED, (t) => t('chat.restartNote.continued', CONTINUED)],
  [REFUSED, (t) => t('chat.restartNote.refused', REFUSED)],
  [UNCONFIRMED, (t) => t('chat.restartNote.unconfirmed', UNCONFIRMED)],
  [NOT_CONNECTED, (t) => t('chat.restartNote.notConnected', NOT_CONNECTED)]
])

/** The restart note in the UI language, or undefined for any other host text. */
export function nativeChatRestartNoteText(text: string, t: Translate): string | undefined {
  return WORDS.get(text)?.(t)
}

/** A restart row's Details: the failed start's cause ahead of its raw detail. */
export function nativeChatRestartFailureDetail(
  text: string,
  failure: AgentSessionFailureFact | undefined,
  detail: string | undefined,
  agentName: string | undefined,
  t: Translate
): string | undefined {
  if (!failure || !WORDS.has(text)) {
    return detail
  }
  const cause = agentSessionFailureSentence(
    failure,
    'row',
    { agentName, retryControl: true },
    mobileAgentSessionFailureSay(t)
  )
  // A cause that quotes the provider's words already says them.
  return detail && !cause.includes(quotedProviderDetail(detail)) ? `${cause}\n\n${detail}` : cause
}
