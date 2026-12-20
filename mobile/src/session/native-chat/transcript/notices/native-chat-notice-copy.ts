import type { Translate } from '../../../../i18n/mobile-i18n'
import type { AgentSessionCompactionTokens } from '../../../../../../src/shared/agent-session/conversation-context/agent-session-compaction'
import { nativeChatCompactionSizes } from '../../../../../../src/shared/native-chat/native-chat-context-usage-summary'

export function nativeChatNoticeCopy(t: Translate) {
  return {
    compaction: t('chat.notice.compaction', 'Context compacted'),
    contextCleared: t('chat.notice.contextCleared', 'Context cleared'),
    forkedFrom: t('chat.notice.forkedFrom', 'Forked from'),
    plan: t('chat.notice.plan', 'Plan'),
    botCreated: t('chat.notice.botCreated', 'Bot created')
  }
}

/** "Context compacted", with the sizes the provider reported when it reported any. */
export function nativeChatCompactionLabel(
  tokens: AgentSessionCompactionTokens,
  t: Translate
): string {
  const label = tokens.idle
    ? t('chat.notice.idleCompaction', 'Context compacted while idle')
    : t('chat.notice.compaction', 'Context compacted')
  const sizes = nativeChatCompactionSizes(tokens)
  if (!sizes) {
    return label
  }
  const { values } = sizes
  const text =
    sizes.copy === 'tokens'
      ? t('chat.notice.compactionTokens', '{{before}} → {{after}} tokens', values)
      : sizes.copy === 'tokensBefore'
        ? t('chat.notice.compactionTokensBefore', 'from {{before}} tokens', values)
        : t('chat.notice.compactionTokensAfter', 'now {{after}} tokens', values)
  return `${label} · ${text}`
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
    'continued-outside-partial': t(
      'chat.hostStatus.continuedOutsidePartial',
      'Only recent messages from outside this chat are shown.'
    ),
    'continued-outside-rewound-partial': t(
      'chat.hostStatus.continuedOutsideRewoundPartial',
      "Only recent outside messages are shown. Earlier replies above are no longer in this conversation's history."
    ),
    'continued-in-new-home': t(
      'chat.hostStatus.continuedInNewHome',
      'Continued in a new Home Chat.'
    ),
    'antigravity-outdated': t(
      'chat.hostStatus.antigravityOutdated',
      'Your Antigravity CLI is older than 1.5.15. A background subagent can be stopped when this chat goes idle, and a finished background command may not show until your next message. Run "agy update", then start a new chat.'
    )
  }
}
