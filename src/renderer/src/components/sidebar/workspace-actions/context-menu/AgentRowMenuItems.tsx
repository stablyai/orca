import { useEffect, useRef, useState } from 'react'
import { Bell, BellOff, Check, Folder, SquareArrowOutUpRight } from 'lucide-react'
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
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { canReopenThread } from '@/components/sidebar/threads/unified/close-archived-pane'
import { isThreadRunning } from '@/components/sidebar/threads/unified/thread-archive-rule'
import { useUnifiedThreads } from '@/components/sidebar/threads/unified/unified-threads-store'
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
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent> & {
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
  const savedRecord = useUnifiedThreads((state) => state.records.get(agent.paneKey))
  const isThread = useUnifiedThreads((state) => state.threadPanes.has(agent.paneKey))
  const archive = useUnifiedThreads((state) => state.actions?.archive)
  // Workspaces mode cannot recover a still-open archived pane, so only offer Mark as done when it can reopen.
  const canMarkDone = Boolean(isThread && archive && savedRecord && canReopenThread(savedRecord))
  const running = useAppStoreKeyWhen(
    canMarkDone,
    'agentStatusByPaneKey',
    (status) => isThreadRunning(status.projection, agent.paneKey),
    false
  )
  return (
    <>
      <DropdownMenuItem onSelect={() => target.open()}>
        <SquareArrowOutUpRight className="size-3.5" />
        {t('components.sidebar.agentRowMenu.open', 'Open')}
      </DropdownMenuItem>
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
      {canMarkDone && archive ? (
        <DropdownMenuItem
          disabled={running}
          onSelect={() => archive(agent.paneKey, { undoToast: true })}
        >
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
