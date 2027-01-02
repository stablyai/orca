import { useAgentStatus } from '@/runtime/agent-status/use-agent-status'
import { PaneMenuEndItems } from '@/components/pane-header/PaneExpandAndClose'
import { Rows2, Columns2 } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut
} from '@/components/ui/dropdown-menu'
import { CopyIdSubmenu } from '@/components/terminal-pane/clipboard/CopyIdSubmenu'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatProviderSessionIdMenuItem } from './NativeChatProviderSessionIdMenuItem'
import { NativeChatCopyOrcaSessionIdMenuItem } from './NativeChatCopyOrcaSessionIdMenuItem'
import { ChatPaneControls } from './ChatPaneControls'
import { useStructuredChatPaneActions } from './use-structured-chat-pane-actions'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'

export function NativeChatStructuredPaneMenuItems({
  pane,
  leadingSeparator,
  splitShortcutLabels,
  resolveOrcaSessionId
}: {
  pane: { tabId: string; worktreeId: string; groupId: string; sessionId: string }
  leadingSeparator: boolean
  splitShortcutLabels?: { right: string; down: string }
  resolveOrcaSessionId?: () => Promise<string | null>
}): React.JSX.Element {
  const t = useTranslate()
  const actions = useStructuredChatPaneActions(pane.tabId, pane.worktreeId, pane.groupId)
  // Why: hashing the key inside the selector would rerun it on every store write.
  const paneKey = chatPaneKey(pane.sessionId)
  const providerSessionId = useAgentStatus(paneKey)?.providerSession?.id
  return (
    <>
      {leadingSeparator ? <DropdownMenuSeparator /> : null}
      <DropdownMenuItem onSelect={actions.onSplitRight}>
        <Columns2 />
        {t('auto.components.terminal.pane.TerminalContextMenu.20e565d865', 'Split Pane Right')}
        <DropdownMenuShortcut>{splitShortcutLabels?.right}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={actions.onSplitDown}>
        <Rows2 />
        {t('auto.components.terminal.pane.TerminalContextMenu.98bccf4fa2', 'Split Pane Down')}
        <DropdownMenuShortcut>{splitShortcutLabels?.down}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <ChatPaneControls
        {...pane}
        lockedHome={actions.lockedHome}
        showFocus={actions.hasFocusTarget()}
      />
      {providerSessionId || resolveOrcaSessionId ? (
        <>
          <DropdownMenuSeparator />
          <CopyIdSubmenu>
            {providerSessionId ? (
              <NativeChatProviderSessionIdMenuItem sessionId={providerSessionId} />
            ) : null}
            {resolveOrcaSessionId ? (
              <NativeChatCopyOrcaSessionIdMenuItem
                inCopyIdSubmenu
                resolveOrcaSessionId={resolveOrcaSessionId}
              />
            ) : null}
          </CopyIdSubmenu>
        </>
      ) : null}
      <PaneMenuEndItems expansion={actions.expansion} close={actions.close} />
    </>
  )
}
