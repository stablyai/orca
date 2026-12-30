import React from 'react'
import { MessageSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { chatTabLabel } from '@/components/tab-bar/model/tab-bar-item-label'
import { useStructuredChatTabNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import { structuredChatDisplayName } from '../../../../shared/agent-session/view/structured-chat-row-name'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

export function WslMovedChatRow({
  chat,
  current,
  onOpen
}: {
  chat: Tab
  current: boolean
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // Why: a tab redrawn from main's layout has no saved label; the chat's own record keeps its name.
  const naming = useStructuredChatTabNaming(chat)
  const label = structuredChatDisplayName(
    chat.customLabel,
    naming.name,
    chat.generatedLabel?.trim() || chat.label,
    naming.userNamed ? 'user' : undefined
  )
  return (
    <button
      type="button"
      data-testid="wsl-moved-chat"
      data-current={current}
      className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-left text-[13px] hover:bg-worktree-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring data-[current=true]:bg-worktree-sidebar-accent"
      onClick={onOpen}
    >
      <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{chatTabLabel(label, t)}</span>
    </button>
  )
}
