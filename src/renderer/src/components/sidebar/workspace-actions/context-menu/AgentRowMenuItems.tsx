import { useEffect, useRef, useState } from 'react'
import { Bell, BellOff, Folder, Square, SquareArrowOutUpRight, Volume2, X } from 'lucide-react'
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
import {
  readAloudSupported,
  startReadingAloud,
  stopReadingAloud,
  useReadingAloud
} from '@/lib/speech/read-aloud-player'
import { agentReplySpeechText } from '../../../../../../shared/speech/read-aloud/agent-reply-speech-text'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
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
      <AgentRowReadAloudMenuItem agent={target.agent} />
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
      {target.dismiss ? (
        <DropdownMenuItem onSelect={target.dismiss}>
          <X className="size-3.5" />
          {t('auto.components.dashboard.DashboardAgentRow.b06e13fcf7', 'Dismiss agent')}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}

/** The reply the row shows, as long as it is the agent's prose: tool stdout and sub-agent rows have none to read. */
function agentRowReplyText(agent: DashboardAgentRow): string {
  if (agent.rowSource === 'subagent') {
    return ''
  }
  const { entry } = agent
  const lastCompleted = entry.lastCompletedAssistantMessageIsToolOutput
    ? undefined
    : entry.lastCompletedAssistantMessage
  const reply = entry.lastAssistantMessageIsToolOutput
    ? lastCompleted
    : (entry.lastAssistantMessage ?? lastCompleted)
  return reply?.trim() ?? ''
}

function AgentRowReadAloudMenuItem({
  agent
}: {
  agent: DashboardAgentRow
}): React.JSX.Element | null {
  const t = useTranslate()
  const sourceId = `agent-row:${agent.paneKey}`
  const reading = useReadingAloud(sourceId)
  // Read once per open: the menu is keyed per open, so a later reply needs a new menu.
  const [reply] = useState(() => agentRowReplyText(agent))
  if (!readAloudSupported() || (!reading && !reply)) {
    return null
  }
  return (
    <DropdownMenuItem
      onSelect={() => {
        if (reading) {
          stopReadingAloud()
          return
        }
        startReadingAloud(
          sourceId,
          agentReplySpeechText(
            reply,
            t('components.native-chat.readAloud.codeBlock', 'Code block.')
          )
        )
      }}
    >
      {reading ? <Square className="size-3.5" /> : <Volume2 className="size-3.5" />}
      {reading
        ? t('components.sidebar.agentRowMenu.stopReading', 'Stop reading')
        : t('components.sidebar.agentRowMenu.readReplyAloud', 'Read reply aloud')}
    </DropdownMenuItem>
  )
}
