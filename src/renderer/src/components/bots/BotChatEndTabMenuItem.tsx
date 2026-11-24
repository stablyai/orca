// End chat on a bot side chat's tab menu, beside Close: Close keeps working chats in the background,
// End chat ends one that has nothing left to do. A chat linked to an outside thread gets none, as in
// its row's menu.
import { CircleX } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_END_CHAT_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import { useBotForChatTab } from './bot-workspace'
import { endBotChatFromRow } from './bot-chat-end'
import { useAppStore } from '@/store'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { selectFolderWorkspaceOnHost } from '../../store/folder-workspaces/folder-workspace-record-index'

export function BotChatEndTabMenuItem({
  worktreeId,
  unifiedTabId,
  sessionId
}: {
  worktreeId: string
  unifiedTabId: string
  sessionId: string | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  // The bot on the tab's own host: the same folder workspace id on another host is another's.
  const tabHostId = useAppStore(
    (state) =>
      state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === unifiedTabId)
        ?.executionHostId
  )
  const bot = useBotForChatTab(worktreeId, tabHostId)
  const supported = useBotHostHas(bot?.hostId ?? 'local', BOTS_END_CHAT_RUNTIME_CAPABILITY)
  const scope = parseWorkspaceKey(worktreeId)
  const linked = useAppStore((state) => {
    const home =
      bot && scope?.type === 'folder'
        ? selectFolderWorkspaceOnHost(state, scope.folderWorkspaceId, bot.hostId)
        : undefined
    return home?.externalConversations?.some((link) => link.sessionId === sessionId) === true
  })
  if (!bot || !sessionId || bot.chatSessionId === sessionId || !supported || linked) {
    return null
  }
  return (
    <ContextMenuItem onSelect={() => void endBotChatFromRow(bot, sessionId)}>
      <CircleX className="size-3.5" />
      {t('bots.endChat.menuItem', 'End chat')}
    </ContextMenuItem>
  )
}
