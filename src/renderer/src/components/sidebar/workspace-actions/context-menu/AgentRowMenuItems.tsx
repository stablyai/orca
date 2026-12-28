import { Input } from '@/components/ui/input'
import { useEffect, useRef, useState } from 'react'
import { Plus, Bell, BellOff, Check, Folder, SquareArrowOutUpRight } from 'lucide-react'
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
      {target.branch && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{t('sidebar.desktopTree.move', 'Move')}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <MoveDestination branch={target.branch} kind="section" />
            <MoveDestination branch={target.branch} kind="project" />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      {target.branch?.toggleChildren && (
        <DropdownMenuItem onSelect={target.branch.toggleChildren}>
          {target.branch.expanded
            ? t('sidebar.desktopTree.hide', 'Hide nested sessions')
            : t('sidebar.desktopTree.show', 'Show nested sessions')}
        </DropdownMenuItem>
      )}
      {target.branch?.toggleParent && (
        <DropdownMenuItem onSelect={target.branch.toggleParent}>
          {target.branch.detached
            ? t('sidebar.desktopTree.restore', 'Restore under parent')
            : t('sidebar.desktopTree.detach', 'Detach to top level')}
        </DropdownMenuItem>
      )}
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

function MoveDestination({
  branch,
  kind
}: {
  branch: NonNullable<AgentRowMenuTarget['branch']>
  kind: 'project' | 'section'
}) {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const project = kind === 'project'
  const names = [
    ...new Set([...branch.items.values()].flatMap((item) => (item[kind] ? [item[kind]] : [])))
  ].sort()
  const current = branch.items.get(branch.key)?.[kind]
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {project
          ? t('sidebar.desktopTree.project', 'Move to project')
          : t('sidebar.desktopTree.section', 'Move to section')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-56" scrollable>
        {project && (
          <Input
            className="h-8 border-0"
            aria-label={t('sidebar.desktopTree.searchLabel', 'Search projects')}
            placeholder={t('sidebar.desktopTree.search', 'Search or create a project')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (!['Escape', 'ArrowDown', 'ArrowUp', 'Tab'].includes(event.key)) {
                event.stopPropagation()
              }
            }}
          />
        )}
        {names
          .filter((name) => name.toLowerCase().includes(query.trim().toLowerCase()))
          .map((name) => (
            <DropdownMenuItem
              key={name}
              disabled={name === current}
              onSelect={() => branch.move(kind, name)}
            >
              <span className="max-w-64 truncate">{name}</span>
              {name === current && <Check />}
            </DropdownMenuItem>
          ))}
        {current && (
          <DropdownMenuItem onSelect={() => branch.move(kind, '')}>
            {t('sidebar.desktopTree.remove', 'Remove from group')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => branch.move(kind, undefined, query.trim())}>
          <Plus />
          {project
            ? t('sidebar.desktopTree.newProject', 'New project')
            : t('sidebar.desktopTree.newSection', 'New section')}
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
