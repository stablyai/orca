import { useContext, useMemo } from 'react'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { ContextMenuSeparator } from '@/components/ui/context-menu'
import { useWorkspaceAgents } from '@/lib/bots/workspaces/bot-workspace'
import { useAppStore } from '@/store/index'
import { AI_VAULT_AGENTS } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { AiVaultSessionSurfaceSwitchMenuItems } from '../../right-sidebar/ai-vault/session-list/AiVaultSessionSurfaceSwitchMenuItems'
import {
  resolveNativeChatCliForkSubject,
  useChatRefusesTerminalCopy,
  type NativeChatTabSession
} from './tab-session-history-switch'
import { runNativeChatCliFork, useNativeChatCliForkPending } from './native-chat-cli-fork-run'

const readAppState = () => useAppStore.getState()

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
  const workspaceAgents = useWorkspaceAgents(tab.worktreeId)
  const chat = useMemo(
    () =>
      resolveNativeChatCliForkSubject(readAppState(), {
        tab: { id: tab.id, worktreeId: tab.worktreeId },
        nativeChat: { sessionId: nativeChat.sessionId, agent: nativeChat.agent },
        bots: workspaceAgents
      }),
    [tab.id, tab.worktreeId, nativeChat.sessionId, nativeChat.agent, workspaceAgents]
  )
  const refused = useChatRefusesTerminalCopy(
    chat ? chat.request.executionHostScope : null,
    tab.worktreeId,
    nativeChat.sessionId
  )
  const pending = useNativeChatCliForkPending(
    chat ? { executionHostScope: chat.request.executionHostScope, sessionId: chat.sessionId } : null
  )
  const agent = AI_VAULT_AGENTS.find((candidate) => candidate === nativeChat.agent)
  if (!chat || refused || !agent) {
    return null
  }
  const Separator = menuKind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
  return (
    <>
      {leadingSeparator ? <Separator /> : null}
      <AiVaultSessionSurfaceSwitchMenuItems
        menuKind={menuKind}
        tooltipSide="right"
        iconClassName={iconClassName}
        cliPending={pending}
        onResumeInNewCli={(event) => {
          event.preventDefault()
          void runNativeChatCliFork({ subject: chat, tab, agent, confirm, onComplete })
        }}
      />
    </>
  )
}
