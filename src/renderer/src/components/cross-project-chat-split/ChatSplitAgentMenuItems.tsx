import { LayoutGrid } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useChatSplitStore } from './chat-split-state'
import { ChatSplitReplacementLabel } from './ChatSplitReplacementLabel'
import {
  chatSplitNeedsReplacement,
  placeChatInWorkbench,
  resolveChatSplitReference
} from './chat-split-placement'

export function ChatSplitAgentMenuItems({
  worktreeId,
  tabId,
  menu = 'context'
}: {
  worktreeId: string
  tabId: string
  menu?: 'context' | 'dropdown'
}): React.JSX.Element | null {
  const t = useTranslate()
  const split = useChatSplitStore((state) => state.snapshot)
  const tab = useAppStore((state) =>
    state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)
  )
  const owner = useAppStore((state) => (tab ? structuredAgentSessionOwnerForTab(state, tab) : null))
  const available = useAppStore((state) =>
    Boolean(resolveChatSplitReference(state, worktreeId, tabId))
  )
  const reference =
    available && tab && owner
      ? { worktreeId, tabId, sessionId: tab.entityId, executionHostId: owner }
      : null
  if (!reference) {
    return null
  }
  const shown = split.panes.some(
    (pane) => pane.reference?.tabId === tabId && pane.reference.executionHostId === owner
  )
  const Item = menu === 'context' ? ContextMenuItem : DropdownMenuItem
  const Sub = menu === 'context' ? ContextMenuSub : DropdownMenuSub
  const Trigger = menu === 'context' ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const Content = menu === 'context' ? ContextMenuSubContent : DropdownMenuSubContent
  const label = shown
    ? t('chatSplit.locateInWorkbench', 'Locate in multi-project workbench')
    : t('chatSplit.addToWorkbench', 'Add to multi-project workbench')
  if (!chatSplitNeedsReplacement(split, reference)) {
    return (
      <Item
        onSelect={() => {
          placeChatInWorkbench(reference)
        }}
      >
        <LayoutGrid className="size-3.5" />
        {label}
      </Item>
    )
  }
  return (
    <Sub>
      <Trigger>
        <LayoutGrid className="size-3.5" />
        {label}
      </Trigger>
      <Content>
        {split.panes.map((pane, index) => {
          return (
            <Item
              key={pane.id}
              onSelect={() => {
                placeChatInWorkbench(reference, pane.id)
              }}
            >
              <ChatSplitReplacementLabel reference={pane.reference} number={index + 1} />
            </Item>
          )
        })}
      </Content>
    </Sub>
  )
}
