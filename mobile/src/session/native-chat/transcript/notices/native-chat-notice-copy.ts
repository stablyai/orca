import type { Translate } from '../../../../i18n/mobile-i18n'
import type { AgentSessionCompactionTokens } from '#shared/agent-session/conversation-context/agent-session-compaction'
import { nativeChatCompactionSizes } from '#shared/native-chat/native-chat-context-usage-summary'

export function nativeChatNoticeCopy(t: Translate) {
  return {
    compaction: t('chat.notice.compaction', 'Context compacted'),
    contextCleared: t('chat.notice.contextCleared', 'Context cleared'),
    forkedFrom: t('chat.notice.forkedFrom', 'Forked from'),
    forkedFromSchedules: t(
      'chat.notice.forkedFromSchedules',
      'Scheduled tasks stayed with the original chat.'
    ),
    plan: t('chat.notice.plan', 'Plan'),
    botCreated: t('chat.notice.botCreated', 'Bot created')
  }
}

/** "Context compacted", and the sizes the provider reported when it reported any. */
export function nativeChatCompactionWords(
  tokens: AgentSessionCompactionTokens,
  t: Translate
): { label: string; sizes?: string } {
  const label = tokens.idle
    ? t('chat.notice.idleCompaction', 'Context compacted while idle')
    : t('chat.notice.compaction', 'Context compacted')
  const sizes = nativeChatCompactionSizes(tokens)
  if (!sizes) {
    return { label }
  }
  const { values } = sizes
  const text =
    sizes.copy === 'tokens'
      ? t('chat.notice.compactionTokens', '{{before}} → {{after}} tokens', values)
      : sizes.copy === 'tokensBefore'
        ? t('chat.notice.compactionTokensBefore', 'from {{before}} tokens', values)
        : t('chat.notice.compactionTokensAfter', 'now {{after}} tokens', values)
  return { label, sizes: text }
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
    'continued-in-copy': t(
      'chat.hostStatus.continuedInCopy',
      "Another app has this Codex conversation open, so Orca continued in a copy. New messages in one won't appear in the other."
    ),
    'continued-in-new-home': t(
      'chat.hostStatus.continuedInNewHome',
      'Continued in a new Home Chat.'
    ),
    'antigravity-outdated': t(
      'chat.hostStatus.antigravityOutdated',
      'Your Antigravity CLI is older than 1.5.15. A background subagent can be stopped when this chat goes idle, and a finished background command may not show until your next message. Run "agy update", then start a new chat.'
    ),
    'dsh-sandbox-kept': t(
      'chat.hostStatus.dshSandboxKept',
      'This chat was saved with the DeepSeek Harness sandbox on, so commands and file changes start in the sandbox. With Full access, requests to run outside it are approved automatically. To work without the sandbox, start a new chat.'
    )
  }
}
