import './native-chat-session-title.css'
import { memo } from 'react'
import { ForkMarkedName } from '@/components/native-chat/fork/ForkMarkedName'
import { chatTabLabel } from '@/components/tab-bar/model/tab-bar-item-label'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useStructuredChatTabNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import { useLiveTabLabel } from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { stripLeadingAgentTitleDecoration } from '#shared/agent-status/title/agent-title-decoration'

/** The tab's title over its chat: tabs in a full strip truncate it. A leaf with its own
 *  subscriptions, so streaming never reaches it. */
export const NativeChatSessionTitle = memo(function NativeChatSessionTitle({
  tabId,
  worktreeId,
  concealed
}: {
  tabId: string
  worktreeId: string
  /** Keeps the title's room, so the conversation doesn't move. */
  concealed: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const tab = useAppStoreEntry('unifiedTabsByWorktree', worktreeId, (tabs) =>
    tabs?.find((entry) => entry.id === tabId)
  )
  const naming = useStructuredChatTabNaming(tab)
  const label = useLiveTabLabel(tab?.id, tab?.label ?? '')
  if (!tab) {
    return null
  }
  // Same text as the tab: a name the user typed keeps its glyphs, and the agent's own is dropped.
  const userName = naming.userNamed ? naming.name : null
  const title =
    userName ??
    tab.customLabel ??
    stripLeadingAgentTitleDecoration(naming.name ?? chatTabLabel(label, t))
  return (
    // Beside the pane's buttons while both fit; under them in a narrow pane.
    <div
      data-native-chat-title=""
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 flex h-full items-center justify-center px-32 @max-lg:top-full @max-lg:h-auto @max-lg:px-2 [[data-native-chat-dock-fit~=transcript]_&]:hidden',
        concealed && 'invisible'
      )}
    >
      <span className="flex max-w-full min-w-0 rounded-full border border-border bg-popover/95 px-2 py-0.5 text-xs font-medium tracking-normal text-popover-foreground shadow-xs backdrop-blur-sm">
        <span className="truncate">
          {naming.forkSourceId ? <ForkMarkedName name={title} iconMark /> : title}
        </span>
      </span>
    </div>
  )
})
