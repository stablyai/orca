import { useContext, useState } from 'react'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { ContextMenuSeparator } from '@/components/ui/context-menu'
import { useAppStore } from '@/store/index'
import { AI_VAULT_AGENTS } from '#shared/ai-vault/contracts/ai-vault-types'
import { AiVaultSessionSurfaceSwitchMenuItems } from '../../right-sidebar/ai-vault/session-list/AiVaultSessionSurfaceSwitchMenuItems'
import {
  resolveTabSessionHistorySubject,
  type NativeChatTabSession
} from './tab-session-history-switch'
import { runNativeChatCliFork, useNativeChatCliForkPending } from './native-chat-cli-fork-run'
import { NativeChatWorktreeForkMenuItem } from '@/components/native-chat/messages/actions/NativeChatWorktreeForkMenuItem'
import { useNativeChatWorktreeForkOffered } from '@/components/native-chat/messages/actions/native-chat-worktree-fork'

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
  // Worktree forks hang on the workspace and host, not on CLI-copy support.
  const worktreeOffered = useNativeChatWorktreeForkOffered(tab.worktreeId)
  const cliCopy = chat && agent ? { chat, agent } : null
  if (!cliCopy && !worktreeOffered) {
    return null
  }
  const Separator = menuKind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
  return (
    <>
      {leadingSeparator ? <Separator /> : null}
      {cliCopy ? (
        <AiVaultSessionSurfaceSwitchMenuItems
          action="copy"
          menuKind={menuKind}
          tooltipSide="right"
          iconClassName={iconClassName}
          cliPending={pending}
          onResumeInNewCli={(event) => {
            event.preventDefault()
            void runNativeChatCliFork({
              subject: cliCopy.chat,
              tab,
              agent: cliCopy.agent,
              confirm,
              onComplete
            })
          }}
        />
      ) : null}
      <NativeChatWorktreeForkMenuItem tab={tab} menuKind={menuKind} onComplete={onComplete} />
    </>
  )
}
