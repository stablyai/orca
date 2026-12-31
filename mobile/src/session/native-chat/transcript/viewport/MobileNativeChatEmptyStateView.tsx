import type { ReactNode } from 'react'
import type { NativeChatEmptyStateCopy } from '#shared/native-chat/native-chat-empty-state'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { MobileStateView } from '../../../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

// The state view's icon size, so the agent's mark stands where its icon would.
const AGENT_MARK_SIZE = 28

/** The app's state view for a chat with nothing to show: who it is with, a title, and one
 *  sentence when it helps. */
export function MobileNativeChatEmptyStateView({
  copy,
  onRetry,
  picture
}: {
  /** With an agent, its mark sits above the title. */
  copy: NativeChatEmptyStateCopy & { agent?: string }
  onRetry?: () => void
  /** Who the chat is with, drawn by the caller (a group's faces). */
  picture?: ReactNode
}) {
  const t = useMobileTranslation()
  const { agent } = copy
  return (
    <MobileStateView
      iconElement={
        picture ?? (agent ? <MobileAgentIcon agentId={agent} size={AGENT_MARK_SIZE} /> : undefined)
      }
      title={copy.title}
      message={copy.subtitle || null}
      action={onRetry && { label: t('common.retry', 'Retry'), onPress: onRetry }}
    />
  )
}
