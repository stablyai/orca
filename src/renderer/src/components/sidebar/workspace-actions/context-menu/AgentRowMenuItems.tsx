import { MessageSquareQuote } from 'lucide-react'
import {
  agentRowConversationReference,
  canReferenceAgentRow
} from '@/lib/agent-row-conversation-reference'
import { referenceConversationInFocusedChat } from '@/components/native-chat/conversation-reference-insertion'
import { useEffect, useRef, useState } from 'react'
import { Bell, BellOff, Folder, SquareArrowOutUpRight } from 'lucide-react'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { isAgentRowUnvisited } from '@/components/sidebar/workspace-card/activity/worktree-card-agent-ack-inputs'
import { CopyTabIdMenuItem } from '@/components/tab-bar/pane-actions/CopyTabIdMenuItem'
import { NativeChatCliForkMenuItems } from '@/components/tab-bar/session-actions/NativeChatCliForkMenuItems'
import { resolveAgentRowMenuTab, type AgentRowMenuTarget } from './agent-row-menu-target'

export function AgentRowAwareMenuContent({
  agentRow,
  worktreeId,
  openedFromKeyboard,
  onClose,
  onCloseAutoFocus,
  children,
  ...props
}: Omit<React.ComponentProps<typeof DropdownMenuContent>, 'onCloseAutoFocus'> & {
  onCloseAutoFocus: (event: Event) => 'parent-picker' | void
  agentRow: AgentRowMenuTarget | null
  worktreeId: string
  openedFromKeyboard: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuContent
      {...props}
      onOpenAutoFocus={(event) => {
        // Radix can miss the key press that mounted this lazy popup.
        if (openedFromKeyboard && event.currentTarget instanceof HTMLElement) {
          const firstItem = event.currentTarget.querySelector<HTMLElement>(
            '[role="menuitem"]:not([data-disabled])'
          )
          if (firstItem) {
            event.preventDefault()
            firstItem.focus()
          }
        }
      }}
      onCloseAutoFocus={(event) => {
        const canceled = event.defaultPrevented
        const handoff = onCloseAutoFocus(event)
        if (canceled || handoff === 'parent-picker') {
          return
        }
        const active = document.activeElement
        const row = agentRow?.element
        if (openedFromKeyboard && row?.isConnected && (!active || active.contains(row))) {
          row.focus({ preventScroll: true })
        }
      }}
    >
      {agentRow ? (
        <>
          <AgentRowMenuItems
            key={agentRow.event.timeStamp}
            target={agentRow}
            worktreeId={worktreeId}
            onClose={onClose}
          />
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Folder className="size-3.5" />
              {t('auto.components.sidebar.WorktreeContextMenu.workspaceSection', 'Workspace')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-52" scrollable>
              {children}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </>
      ) : (
        children
      )}
    </DropdownMenuContent>
  )
}

function AgentRowMenuItems({
  target,
  worktreeId,
  onClose
}: {
  target: AgentRowMenuTarget
  worktreeId: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const { agent } = target
  const [tab] = useState(() => resolveAgentRowMenuTab(useAppStore.getState(), worktreeId, agent))
  const [unread] = useState(() =>
    isAgentRowUnvisited(
      agent,
      useAppStore.getState().acknowledgedAgentsByPaneKey[agent.paneKey] ?? 0
    )
  )
  // Only rows that can show unread emphasis get the toggle; sub-agent and turnless rows never do.
  const markable = isAgentRowUnvisited(agent, 0)
  return (
    <>
      <DropdownMenuItem onSelect={() => target.open()}>
        <SquareArrowOutUpRight className="size-3.5" />
        {t('components.sidebar.agentRowMenu.open', 'Open')}
      </DropdownMenuItem>
      {canReferenceAgentRow(agent) ? (
        <DropdownMenuItem
          onSelect={() =>
            void referenceConversationInFocusedChat(agentRowConversationReference(agent))
          }
        >
          <MessageSquareQuote className="size-3.5" />
          {t('components.native-chat.conversationReference.reference', 'Reference conversation')}
        </DropdownMenuItem>
      ) : null}
      {markable ? (
        <DropdownMenuItem
          onSelect={() =>
            unread
              ? appStoreActions.acknowledgeAgents([agent.paneKey], undefined, 'explicit')
              : appStoreActions.unacknowledgeAgents([agent.paneKey])
          }
        >
          {unread ? <BellOff className="size-3.5" /> : <Bell className="size-3.5" />}
          {unread
            ? t('auto.components.sidebar.WorktreeContextMenu.8dacff1fe0', 'Mark Read')
            : t('auto.components.sidebar.WorktreeContextMenu.f50603c6b2', 'Mark Unread')}
        </DropdownMenuItem>
      ) : null}
      {tab ? (
        <CopyTabIdMenuItem
          reference={tab.reference}
          label={t('components.sidebar.agentRowMenu.copyId', 'Copy ID')}
        />
      ) : null}
      {tab?.localChat ? (
        <NativeChatCliForkMenuItems
          tab={tab.localChat.tab}
          nativeChat={tab.localChat.nativeChat}
          leadingSeparator={false}
          menuKind="dropdown"
          // Keyed per open, so a late fork completion closes only the menu that started it.
          onComplete={() => {
            if (live.current) {
              onClose()
            }
          }}
        />
      ) : null}
    </>
  )
}
