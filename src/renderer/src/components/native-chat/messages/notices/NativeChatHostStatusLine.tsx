import {
  AGENT_SESSION_HOST_STATUS_COPY as HOST_STATUS_COPY,
  type AgentSessionHostStatusPresentation
} from '../../../../../../shared/agent-session/view/agent-session-host-status-rows'
import { translate } from '@/i18n/i18n'

const HOST_STATUS_WORDS: Record<AgentSessionHostStatusPresentation, () => string> = {
  'history-repaired': () =>
    translate(
      'components.native-chat.notices.historyRepaired',
      HOST_STATUS_COPY['history-repaired']
    ),
  'history-item-too-large': () =>
    translate(
      'components.native-chat.notices.historyItemTooLarge',
      HOST_STATUS_COPY['history-item-too-large']
    ),
  'continued-outside': () =>
    translate(
      'components.native-chat.notices.continuedOutside',
      HOST_STATUS_COPY['continued-outside']
    ),
  'continued-outside-rewound': () =>
    translate(
      'components.native-chat.notices.continuedOutsideRewound',
      HOST_STATUS_COPY['continued-outside-rewound']
    ),
  'antigravity-outdated': () =>
    translate(
      'components.native-chat.notices.antigravityOutdated',
      HOST_STATUS_COPY['antigravity-outdated']
    )
}

export function NativeChatHostStatusLine({
  presentation,
  tone
}: {
  presentation: AgentSessionHostStatusPresentation
  tone?: string
}): React.JSX.Element {
  // The look of any other host status line; only the words are the reader's.
  return (
    <p
      className={`min-w-0 max-w-full select-text text-sm [overflow-wrap:anywhere] ${tone === 'warning' ? 'text-chat-warning' : 'text-chat-foreground-faint'}`}
    >
      {HOST_STATUS_WORDS[presentation]()}
    </p>
  )
}
