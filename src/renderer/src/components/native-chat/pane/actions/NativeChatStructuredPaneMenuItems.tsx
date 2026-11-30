import { useAgentStatus } from '@/runtime/agent-status/use-agent-status'
import { PanelBottomClose, PanelRightClose, X } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { NativeChatProviderSessionIdMenuItem } from './NativeChatProviderSessionIdMenuItem'
import { NativeChatCopyOrcaSessionIdMenuItem } from './NativeChatCopyOrcaSessionIdMenuItem'
import { useStructuredChatPaneActions } from './use-structured-chat-pane-actions'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { splitChatWithinTab } from '../routing/split-chat-within-tab'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { useAppStore } from '@/store'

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
  const closeShortcut = useShortcutLabel('tab.close')
  // Why: hashing the key inside the selector would rerun it on every store write.
  const paneKey = chatPaneKey(pane.sessionId)
  const providerSessionId = useAgentStatus(paneKey)?.providerSession?.id
  const canSplitWithinTab = useAppStore((state) =>
    isTuiAgent(
      state.unifiedTabsByWorktree[pane.worktreeId]?.find((tab) => tab.id === pane.tabId)
        ?.agentSessionAgent
    )
  )
  return (
    <>
      {leadingSeparator ? <DropdownMenuSeparator /> : null}
      <DropdownMenuItem onSelect={actions.onSplitRight}>
        <PanelRightClose />
        {t('components.native-chat.splitRight', 'Split Right')}
        <DropdownMenuShortcut>{splitShortcutLabels?.right}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={actions.onSplitDown}>
        <PanelBottomClose />
        {t('components.native-chat.splitDown', 'Split Down')}
        <DropdownMenuShortcut>{splitShortcutLabels?.down}</DropdownMenuShortcut>
      </DropdownMenuItem>
      {canSplitWithinTab ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            {t('components.native-chat.splitWithinTab', 'Split Within Tab')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem
              onSelect={() =>
                splitChatWithinTab(pane.worktreeId, pane.groupId, pane.tabId, 'horizontal')
              }
            >
              <PanelRightClose />
              {t('components.native-chat.splitRight', 'Split Right')}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                splitChatWithinTab(pane.worktreeId, pane.groupId, pane.tabId, 'vertical')
              }
            >
              <PanelBottomClose />
              {t('components.native-chat.splitDown', 'Split Down')}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : null}
      {providerSessionId || resolveOrcaSessionId ? (
        <>
          <DropdownMenuSeparator />
          {providerSessionId ? (
            <NativeChatProviderSessionIdMenuItem sessionId={providerSessionId} />
          ) : null}
          {resolveOrcaSessionId ? (
            <NativeChatCopyOrcaSessionIdMenuItem resolveOrcaSessionId={resolveOrcaSessionId} />
          ) : null}
        </>
      ) : null}
      {actions.canClosePane ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={actions.onClosePane}>
            <X />
            {actions.closeLabel}
            <DropdownMenuShortcut>{closeShortcut}</DropdownMenuShortcut>
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  )
}
