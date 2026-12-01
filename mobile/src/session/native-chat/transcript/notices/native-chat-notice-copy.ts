import type { Translate } from '../../../../i18n/mobile-i18n'
import {
  AGENT_ACCOUNT_NOT_MOVED_COPY,
  AGENT_ACCOUNT_SWITCH_COPY,
  CHAT_ACCOUNT_SWITCH_COPY,
  CHAT_ACCOUNT_SWITCH_WAIT_COPY,
  type AgentAccountSwitchNotice
} from '../../../../../../src/shared/native-chat/transcript/notices/agent-account-switch-notice'
import { formatUsageLimitResetClock } from '../../../../../../src/shared/agent-session/failures/agent-session-usage-limit'

export function nativeChatAccountSwitchCopy(
  notice: AgentAccountSwitchNotice,
  t: Translate,
  locale: string
): string {
  if ('scope' in notice) {
    return notice.resetsAt === undefined
      ? t('chat.notice.chatAccountSwitch', CHAT_ACCOUNT_SWITCH_COPY, { to: notice.to })
      : t('chat.notice.chatAccountSwitchWaiting', CHAT_ACCOUNT_SWITCH_WAIT_COPY, {
          to: notice.to,
          time: formatUsageLimitResetClock(notice.resetsAt, undefined, locale, {
            hour24: locale.toLowerCase().startsWith('zh')
          })
        })
  }
  return 'reason' in notice
    ? t('chat.notice.accountNotMoved', AGENT_ACCOUNT_NOT_MOVED_COPY, {
        to: notice.to,
        reason: notice.reason
      })
    : t('chat.notice.accountSwitch', AGENT_ACCOUNT_SWITCH_COPY, {
        from: notice.from,
        to: notice.to
      })
}

export function nativeChatNoticeCopy(t: Translate) {
  return {
    compaction: t('chat.notice.compaction', 'Context compacted'),
    contextCleared: t('chat.notice.contextCleared', 'Context cleared'),
    forkedFrom: t('chat.notice.forkedFrom', 'Forked from'),
    plan: t('chat.notice.plan', 'Plan'),
    botCreated: t('chat.notice.botCreated', 'Bot created')
  }
}

export function nativeChatHostStatusCopy(t: Translate) {
  return {
    'history-repaired': t(
      'chat.hostStatus.historyRepaired',
      "Part of this chat's history couldn't be loaded."
    ),
    'history-item-too-large': t(
      'chat.hostStatus.historyItemTooLarge',
      'This part of the chat was too large to show.'
    ),
    'continued-outside': t('chat.hostStatus.continuedOutside', 'Continued outside this chat.'),
    'continued-outside-rewound': t(
      'chat.hostStatus.continuedOutsideRewound',
      "Continued outside this chat. Earlier replies above are no longer in this conversation's history."
    ),
    'antigravity-outdated': t(
      'chat.hostStatus.antigravityOutdated',
      'Your Antigravity CLI is older than 1.5.15. A background subagent can be stopped when this chat goes idle, and a finished background command may not show until your next message. Run "agy update", then start a new chat.'
    )
  }
}
