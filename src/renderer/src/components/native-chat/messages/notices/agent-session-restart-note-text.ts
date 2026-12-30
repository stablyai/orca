// The host journals restart notes in English, so chats saved earlier and older servers carry the same text.
// They are matched by that text and shown in neutral words.

import type { Translate } from '@/i18n/use-translate'
import {
  AGENT_SESSION_RESTART_CONTINUATION_NOTE as CONTINUED,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE as REFUSED,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE as UNCONFIRMED,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE as NOT_CONNECTED,
  AGENT_SESSION_UPDATE_CONTINUATION_NOTE as UPDATE_CONTINUED,
  AGENT_SESSION_UPDATE_CONTINUATION_REFUSED_NOTE as UPDATE_REFUSED,
  AGENT_SESSION_UPDATE_CONTINUATION_UNCONFIRMED_NOTE as UPDATE_UNCONFIRMED,
  AGENT_SESSION_UPDATE_NOT_CONNECTED_NOTE as UPDATE_NOT_CONNECTED
} from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'

const WORDS = new Map<string, (t: Translate) => string>([
  [
    CONTINUED,
    (t) =>
      t(
        'components.native-chat.notices.restartContinued',
        'The agent was asked to continue after the restart.'
      )
  ],
  [
    REFUSED,
    (t) =>
      t(
        'components.native-chat.notices.restartContinueRefused',
        "This chat couldn't continue after the restart. Send a message to continue it."
      )
  ],
  [
    UNCONFIRMED,
    (t) =>
      t(
        'components.native-chat.notices.restartContinueUnconfirmed',
        "This agent was asked to continue after the restart, but there's no confirmation that it did. Check its latest reply before sending another message."
      )
  ],
  [
    NOT_CONNECTED,
    (t) =>
      t(
        'components.native-chat.notices.restartNotConnected',
        "This chat couldn't reconnect after the restart, so the agent wasn't asked to continue."
      )
  ],
  [UPDATE_CONTINUED, (t) => t('components.native-chat.notices.updateContinued', UPDATE_CONTINUED)],
  [
    UPDATE_REFUSED,
    (t) => t('components.native-chat.notices.updateContinueRefused', UPDATE_REFUSED)
  ],
  [
    UPDATE_UNCONFIRMED,
    (t) => t('components.native-chat.notices.updateContinueUnconfirmed', UPDATE_UNCONFIRMED)
  ],
  [
    UPDATE_NOT_CONNECTED,
    (t) => t('components.native-chat.notices.updateNotConnected', UPDATE_NOT_CONNECTED)
  ]
])

/** The restart note in the UI language, or undefined for any other host text. */
export function agentSessionRestartNoteText(text: string, t: Translate): string | undefined {
  return WORDS.get(text)?.(t)
}
