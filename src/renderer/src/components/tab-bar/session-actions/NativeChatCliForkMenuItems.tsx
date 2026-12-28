import { useContext, useState } from 'react'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { ContextMenuSeparator } from '@/components/ui/context-menu'
import { useAppStore } from '@/store/index'
import { AI_VAULT_AGENTS } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { AiVaultSessionSurfaceSwitchMenuItems } from '../../right-sidebar/ai-vault/session-list/AiVaultSessionSurfaceSwitchMenuItems'
import {
  resolveTabSessionHistorySubject,
  type NativeChatTabSession
} from './tab-session-history-switch'
import { runNativeChatCliFork, useNativeChatCliForkPending } from './native-chat-cli-fork-run'
import { ChatMoveToHostMenuItem } from '../../native-chat/pane/move/ChatMoveToHostMenuItem'

export function NativeChatCliForkMenuItems({
  tab,
  nativeChat,
  leadingSeparator,
  menuKind = 'context',
  iconClassName,
  onComplete
}: {
  tab: { id: string; worktreeId: string }
  nativeChat: NativeChatTabSession
  leadingSeparator: boolean
  menuKind?: 'context' | 'dropdown'
  iconClassName?: string
  onComplete?: () => void
}): React.JSX.Element | null {
  const confirm = useContext(ConfirmationDialogContext)
  const [subject] = useState(() =>
    resolveTabSessionHistorySubject(useAppStore.getState(), { tab, nativeChat })
  )
  const chat = subject?.kind === 'chat' ? subject : null
  const pending = useNativeChatCliForkPending(
    chat ? { executionHostScope: chat.request.executionHostScope, sessionId: chat.sessionId } : null
  )
  const agent = AI_VAULT_AGENTS.find((candidate) => candidate === nativeChat.agent)
  if (!chat || !agent) {
    return null
  }
  const Separator = menuKind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
  return (
    <>
      {leadingSeparator ? <Separator /> : null}
      <AiVaultSessionSurfaceSwitchMenuItems
        action="copy"
        menuKind={menuKind}
        tooltipSide="right"
        iconClassName={iconClassName}
        cliPending={pending}
        onResumeInNewCli={(event) => {
          event.preventDefault()
          void runNativeChatCliFork({ subject: chat, tab, agent, confirm, onComplete })
        }}
      />
      <ChatMoveToHostMenuItem
        source={{ kind: 'chat', sessionId: nativeChat.sessionId }}
        worktreeId={tab.worktreeId}
        menuKind={menuKind}
        tabId={tab.id}
        onMoved={onComplete}
      />
    </>
  )
}
