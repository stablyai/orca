import { useEffect, useRef, useState } from 'react'
import { Bell, BellOff, Check, Folder, Square, SquareArrowOutUpRight, Volume2 } from 'lucide-react'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import { useShallow } from '@/store/shallow'
import { appStoreActions } from '@/store/actions'
import { canReopenThread } from '@/components/sidebar/threads/unified/close-archived-pane'
import { useThreadRunning } from '@/components/sidebar/threads/unified/use-thread-running'
import { useUnifiedThreads } from '@/components/sidebar/threads/unified/unified-threads-store'
import { useTranslate } from '@/i18n/use-translate'
import { useAgentStatusSelector } from '@/runtime/agent-status/use-agent-status'
import { isAgentRowUnvisited } from '@/components/sidebar/workspace-card/activity/worktree-card-agent-ack-inputs'
import { CopyTabIdMenuItem } from '@/components/tab-bar/pane-actions/CopyTabIdMenuItem'
import { NativeChatCliForkMenuItems } from '@/components/tab-bar/session-actions/NativeChatCliForkMenuItems'
import {
  readAloudSupported,
  startReadingAloud,
  stopReadingAloud,
  useReadingAloud,
  type ReadAloudSource
} from '@/lib/speech/read-aloud-player'
import { agentReplySpeechText } from '#shared/speech/read-aloud/agent-reply-speech-text'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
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
  // Workspaces mode can only recover an archived pane if it can reopen.
  const markDone = useUnifiedThreads(
    useShallow((state) => {
      const record = state.records.get(agent.paneKey)
      return state.actions &&
        state.threadPanes.has(agent.paneKey) &&
        record &&
        canReopenThread(record)
        ? { archive: state.actions.archive, projection: state.projection }
        : null
    })
  )
  const running = useThreadRunning(markDone?.projection ?? null, agent.paneKey)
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
      <AgentRowReadAloudMenuItem paneKey={agent.paneKey} />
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
      {markDone ? (
        <DropdownMenuItem
          disabled={running}
          onSelect={() => markDone.archive(agent.paneKey, { undoToast: true })}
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

/** The agent's latest prose in the row's current conversation; tool output and errors have none to read. */
function agentReplyText(entry: AgentStatusEntry | undefined): string {
  const lastCompleted = entry?.lastCompletedAssistantMessageIsReply
    ? entry.lastCompletedAssistantMessage
    : undefined
  const reply = entry?.lastAssistantMessageIsToolOutput
    ? lastCompleted
    : (entry?.lastAssistantMessage ?? lastCompleted)
  return reply?.trim() ?? ''
}

function agentRowReadAloudSource(paneKey: string): ReadAloudSource {
  return {
    key: `agent-row:${paneKey}`,
    onRetired: (stop) =>
      useAppStore.getState().agentStatusByPaneKey.subscribe(paneKey, () => {
        if (!useAppStore.getState().agentStatusByPaneKey.has(paneKey)) {
          stop()
        }
      })
  }
}

function AgentRowReadAloudMenuItem({ paneKey }: { paneKey: string }): React.JSX.Element | null {
  const t = useTranslate()
  const sourceId = `agent-row:${paneKey}`
  const reading = useReadingAloud(sourceId)
  // Live, so a menu left open never reads a conversation its row has moved on from.
  const reply = useAgentStatusSelector(paneKey, agentReplyText)
  // The item stays put while the menu is open, even once its reply is gone.
  const [offered] = useState(reply !== '')
  if (!readAloudSupported() || (!reading && !offered)) {
    return null
  }
  return (
    <DropdownMenuItem
      disabled={!reading && reply === ''}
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
          ),
          { source: agentRowReadAloudSource(paneKey) }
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
