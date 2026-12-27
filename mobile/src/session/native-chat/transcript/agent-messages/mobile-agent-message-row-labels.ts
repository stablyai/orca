import {
  agentMessageHeadingNamesRecipient,
  type AgentMessageHeading
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import type { Translate } from '../../../../i18n/mobile-i18n'

/** The full lead read before the name: the row's spoken label, and the merged-entry word when
 *  `standalone` (a lead with no name after it). */
export function mobileAgentMessageLead(
  heading: AgentMessageHeading,
  t: Translate,
  standalone = false
): string {
  switch (heading) {
    case 'started':
    case 'started-agent':
      return standaloneWords(t('chat.agentMessage.row.started', 'Started'), standalone)
    case 'reopened-worker':
      return standaloneWords(t('chat.agentMessage.row.reopened', 'Reopened'), standalone)
    case 'followed-up-worker':
      return standalone
        ? t('chat.agentMessage.event.followedUp', 'Sent follow-up')
        : t('chat.agentMessage.row.followedUp', 'Sent follow-up to')
    case 'handed-off':
      return standalone
        ? t('chat.agentMessage.event.handedOff', 'Handed off')
        : t('chat.agentMessage.row.handedOff', 'Handed off to')
    case 'task':
      return standalone
        ? t('chat.agentMessage.event.task', 'Task')
        : t('chat.agentMessage.row.task', 'Task from')
    case 'worker':
      return standalone
        ? t('chat.agentMessage.event.update', 'Update')
        : t('chat.agentMessage.row.update', 'Update from')
    case 'coordinator':
    case 'generic':
      return standalone
        ? t('chat.agentMessage.event.message', 'Message')
        : t('chat.agentMessage.row.message', 'Message from')
  }
}

/** A start or reopen lead reads whole on its own; one that joins a name with a colon ("再開:")
 *  drops it when no name follows. */
function standaloneWords(words: string, standalone: boolean): string {
  return standalone ? words.replace(/\s*[:：]\s*$/u, '') : words
}

/** Stands in for a missing name: a follow-up or a hand-off names who received it, so it takes the
 *  recipient form; every other heading keeps the sender-form fallback it always used. */
export function mobileAgentMessageUnnamed(heading: AgentMessageHeading, t: Translate): string {
  return agentMessageHeadingNamesRecipient(heading)
    ? t('chat.agentMessage.unnamedRecipient', 'an agent')
    : t('session.agentMessageAttribution.unnamedSender', 'an agent')
}

/** The one word drawn before the name for a start, a hand-off or a task; a plain message draws none. */
export function mobileAgentMessageKind(heading: AgentMessageHeading, t: Translate): string | null {
  switch (heading) {
    case 'started':
    case 'started-agent':
      return t('chat.agentMessage.kind.started', 'Started')
    case 'reopened-worker':
      return t('chat.agentMessage.kind.reopened', 'Reopened')
    case 'followed-up-worker':
      return t('chat.agentMessage.kind.followedUp', 'Follow-up')
    case 'handed-off':
      return t('chat.agentMessage.kind.handedOff', 'Handed off')
    case 'task':
      return t('chat.agentMessage.kind.task', 'Task')
    case 'worker':
    case 'coordinator':
    case 'generic':
      return null
  }
}
