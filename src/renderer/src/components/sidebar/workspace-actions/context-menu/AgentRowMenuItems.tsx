import { useState } from 'react'
import {
  Bell,
  BellOff,
  Check,
  Folder,
  MessageSquareQuote,
  SquareArrowOutUpRight
} from 'lucide-react'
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
import { useRowArchive } from '@/components/sidebar/threads/unified/use-row-archive'
import { useTranslate } from '@/i18n/use-translate'
import { isAgentRowUnvisited } from '@/components/sidebar/workspace-card/activity/worktree-card-agent-ack-inputs'
import { CopyTabIdMenuItem } from '@/components/tab-bar/pane-actions/CopyTabIdMenuItem'
import { useAgentRowConversationName } from '@/components/dashboard/rows/use-agent-row-conversation-name'
import { referenceConversationInFocusedChat } from '@/components/native-chat/conversation-reference-insertion'
import {
  agentRowConversationReference,
  canReferenceAgentRow
} from '@/lib/agent-row-conversation-reference'
import { resolveAgentRowMenuTab, type AgentRowMenuTarget } from './agent-row-menu-target'

export function AgentRowAwareMenuContent({
  agentRow,
  worktreeId,
  openedFromKeyboard,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent> & {
  agentRow: AgentRowMenuTarget | null
  worktreeId: string
  openedFromKeyboard: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuContent
      {...props}
      onOpenAutoFocus={(event) => {
        // Radix misses the key press that mounted this lazy popup; Enter must still act on the first item.
        if (openedFromKeyboard && event.currentTarget instanceof HTMLElement) {
          event.preventDefault()
          event.currentTarget.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
        }
      }}
      onCloseAutoFocus={(event) => {
        props.onCloseAutoFocus?.(event)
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
  worktreeId
}: {
  target: AgentRowMenuTarget
  worktreeId: string
}): React.JSX.Element {
  const t = useTranslate()
  const { agent } = target
  const conversationName = useAgentRowConversationName(agent)
  const displayTitle = target.title?.trim() || conversationName?.trim() || undefined
  const [reference] = useState(() =>
    resolveAgentRowMenuTab(useAppStore.getState(), worktreeId, agent)
  )
  const [unread] = useState(() =>
    isAgentRowUnvisited(
      agent,
      useAppStore.getState().acknowledgedAgentsByPaneKey[agent.paneKey] ?? 0
    )
  )
  // Only rows that can show unread emphasis get the toggle; sub-agent and turnless rows never do.
  const markable = isAgentRowUnvisited(agent, 0)
  const { dismissAs, onArchive } = useRowArchive(agent.paneKey)
  const running = dismissAs === 'running'
  const select = (action: () => void) => () => target.thread.run(action)
  return (
    <>
      <DropdownMenuItem onSelect={select(target.open)}>
        <SquareArrowOutUpRight className="size-3.5" />
        {t('components.sidebar.agentRowMenu.open', 'Open')}
      </DropdownMenuItem>
      {canReferenceAgentRow(agent) ? (
        <DropdownMenuItem
          onSelect={() =>
            void referenceConversationInFocusedChat(
              agentRowConversationReference(agent, displayTitle)
            )
          }
        >
          <MessageSquareQuote className="size-3.5" />
          {t('components.native-chat.conversationReference.reference', 'Reference conversation')}
        </DropdownMenuItem>
      ) : null}
      {markable ? (
        <DropdownMenuItem
          onSelect={select(() =>
            unread
              ? appStoreActions.acknowledgeAgents([agent.paneKey], undefined, 'explicit')
              : appStoreActions.unacknowledgeAgents([agent.paneKey])
          )}
        >
          {unread ? <BellOff className="size-3.5" /> : <Bell className="size-3.5" />}
          {unread
            ? t('auto.components.sidebar.WorktreeContextMenu.8dacff1fe0', 'Mark Read')
            : t('auto.components.sidebar.WorktreeContextMenu.f50603c6b2', 'Mark Unread')}
        </DropdownMenuItem>
      ) : null}
      {reference ? (
        <CopyTabIdMenuItem
          reference={reference}
          label={t('components.sidebar.agentRowMenu.copyId', 'Copy ID')}
        />
      ) : null}
      {onArchive ? (
        <DropdownMenuItem disabled={running} onSelect={select(() => onArchive(agent.paneKey))}>
          <Check className="size-3.5" />
          {t('threads.markDone', 'Mark as done')}
          {running ? (
            <span className="ml-auto pl-4 text-xs">{t('threads.running', 'Running')}</span>
          ) : null}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}
