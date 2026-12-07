import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { Columns2, LayoutGrid, List, Maximize2, Minimize2, Rows2, X } from 'lucide-react'
import { useAppStore } from '@/store'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PaneSplitTree } from '@/components/pane-resize/PaneSplitTree'
import { registerTabGroupBody } from '@/components/tab-group/retained-pane/tab-group-body-geometry'
import { tabGroupBodyAnchorName } from '@/components/tab-group/retained-pane/tab-group-body-anchor'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { ChatSplitPicker } from './ChatSplitPicker'
import { ChatSplitPaneStatus } from './ChatSplitPaneStatus'
import { ChatSplitCatalog } from './ChatSplitCatalog'
import { ChatSplitDragScope } from './ChatSplitDragScope'
import { focusChatSplitPane } from './chat-split-activation'
import { chatSplitAnchorId, useChatSplitStore } from './chat-split-state'
import { chatSplitGrid } from './chat-split-layout'
import { resolveChatSplitTab } from './chat-split-reference'
import { ChatSplitPaneMenu } from './ChatSplitPaneMenu'
import { registerChatSplitTerminalAnchor } from './chat-split-terminal-anchors'

function Action({
  label,
  onClick,
  disabled,
  children
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="[-webkit-app-region:no-drag]"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function ChatSplitPane({ id }: { id: string }): React.JSX.Element {
  const t = useTranslate()
  const split = useChatSplitStore((state) => state.snapshot)
  const reference = split.panes.find((pane) => pane.id === id)?.reference
  const tab = useAppStore((state) => (reference ? resolveChatSplitTab(state, reference) : null))
  const sleptAt = useAppStore((state) =>
    tab?.contentType === 'agent-session'
      ? state.structuredChatSleptAtByPaneKey[chatPaneKey(tab.entityId)]
      : undefined
  )
  const anchorId = chatSplitAnchorId(id)
  const registerBody = useCallback(
    (body: HTMLDivElement | null) => {
      if (!body) {
        return
      }
      const releaseBody = registerTabGroupBody(anchorId, body)
      const releaseTerminal = registerChatSplitTerminalAnchor(id, body)
      return () => {
        releaseTerminal()
        releaseBody()
      }
    },
    [anchorId, id]
  )
  const { setNodeRef } = useDroppable({ id })
  const add = (side: 'right' | 'down'): void => {
    const added = useChatSplitStore.getState().addPane(id, side, null)
    if (added) {
      focusChatSplitPane(added)
    }
  }
  return (
    <section
      ref={setNodeRef}
      className="relative flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden"
      data-chat-split-pane={id}
      onPointerDown={() => focusChatSplitPane(id)}
      onFocusCapture={() => focusChatSplitPane(id)}
    >
      <ChatSplitPaneMenu paneId={id}>
        <div
          className={`flex shrink-0 items-center gap-1 border-b p-1 ${id === split.focusedPane ? 'bg-accent text-accent-foreground' : 'bg-background text-foreground'}`}
          data-chat-split-pane-header=""
        >
          {tab && typeof sleptAt !== 'number' ? <ChatSplitPaneStatus tab={tab} /> : null}
          <div className="min-w-0 flex-1">
            <ChatSplitPicker paneId={id} />
          </div>
          <Action
            label={
              split.maximizedPane === id
                ? t('chatSplit.restore', 'Restore panels')
                : t('chatSplit.maximize', 'Maximize panel')
            }
            onClick={() => {
              useChatSplitStore.getState().toggleMaximize(id)
              focusChatSplitPane(id)
            }}
          >
            {split.maximizedPane === id ? (
              <Minimize2 className="size-3.5" />
            ) : (
              <Maximize2 className="size-3.5" />
            )}
          </Action>
          <Action label={t('chatSplit.splitRight', 'Split right')} onClick={() => add('right')}>
            <Columns2 className="size-3.5" />
          </Action>
          <Action label={t('chatSplit.splitDown', 'Split down')} onClick={() => add('down')}>
            <Rows2 className="size-3.5" />
          </Action>
          <Action
            label={t('chatSplit.remove', 'Remove from workbench')}
            onClick={() => {
              const store = useChatSplitStore.getState()
              store.removePane(id)
              focusChatSplitPane(useChatSplitStore.getState().snapshot.focusedPane)
            }}
          >
            <X className="size-3.5" />
          </Action>
        </div>
      </ChatSplitPaneMenu>
      <div
        ref={registerBody}
        className="relative flex flex-1 min-w-0 min-h-0 items-center justify-center bg-background text-foreground"
        style={{ anchorName: tabGroupBodyAnchorName(anchorId) }}
        data-tab-group-body-id={anchorId}
      >
        {!tab || typeof sleptAt === 'number' ? (
          <p className="max-w-xs px-4 text-center text-sm text-muted-foreground">
            {!reference
              ? t('chatSplit.empty', 'Choose a chat above, or drag one here from Project chats.')
              : typeof sleptAt === 'number'
                ? t(
                    'chatSplit.sleeping',
                    'This chat is sleeping. Reopen it in its project, or choose another chat above.'
                  )
                : t(
                    'chatSplit.missing',
                    'This chat is unavailable. Open it in its project, or choose another chat above.'
                  )}
          </p>
        ) : null}
      </div>
    </section>
  )
}

export function ChatSplitWorkbench(): React.JSX.Element {
  const t = useTranslate()
  const split = useChatSplitStore((state) => state.snapshot)
  const catalogOpen = split.catalogOpen ?? false
  const rightSidebarOpen = useAppStore((state) => state.rightSidebarOpen)
  const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
  const activeHost = useAppStore((state) => state.activeWorkspaceExecutionHostId)
  const sessionReady = useAppStore((state) => state.workspaceSessionReady)
  const activeGroupId = useAppStore((state) =>
    state.activeWorktreeId ? state.activeGroupIdByWorktree[state.activeWorktreeId] : undefined
  )
  const activeTabId = useAppStore((state) =>
    state.activeWorktreeId
      ? selectActiveTabForWorktree(state, state.activeWorktreeId)?.id
      : undefined
  )
  const previousNavigation = useRef<{
    key: string
    worktreeId: string | null
    tabId: string | undefined
  } | null>(null)
  useEffect(() => {
    if (!sessionReady) {
      return
    }
    const navigation = JSON.stringify([activeWorktreeId, activeHost, activeGroupId, activeTabId])
    const previous = previousNavigation.current
    previousNavigation.current = {
      key: navigation,
      worktreeId: activeWorktreeId,
      tabId: activeTabId
    }
    if (!activeWorktreeId || previous === null || previous.key === navigation) {
      return
    }
    const state = useAppStore.getState()
    const previousTab = previous.tabId
    if (
      previousTab &&
      previous.worktreeId &&
      !state.unifiedTabsByWorktree[previous.worktreeId]?.some((tab) => tab.id === previousTab) &&
      !split.panes.some((pane) => pane.reference?.tabId === previousTab)
    ) {
      focusChatSplitPane(split.focusedPane)
      return
    }
    const pane = split.panes.find(
      ({ reference }) =>
        reference?.worktreeId === activeWorktreeId &&
        reference.executionHostId === activeHost &&
        reference.tabId === activeTabId
    )
    const tab = pane?.reference && resolveChatSplitTab(useAppStore.getState(), pane.reference)
    if (
      !pane ||
      (tab &&
        ((activeGroupId && activeGroupId !== tab.groupId) ||
          (activeTabId && activeTabId !== tab.id)))
    ) {
      useChatSplitStore.getState().update({ enabled: false })
    } else if (pane.id !== split.focusedPane) {
      useChatSplitStore.getState().update({ focusedPane: pane.id })
    }
  }, [
    activeWorktreeId,
    activeHost,
    activeGroupId,
    activeTabId,
    sessionReady,
    split.panes,
    split.focusedPane
  ])
  return (
    <ChatSplitDragScope>
      <div
        className="absolute inset-0 flex min-h-0 min-w-0 flex-col bg-background text-foreground"
        data-cross-project-chat-split=""
      >
        <div className="right-sidebar-header-drag flex shrink-0 items-center gap-2 border-b px-3 py-1">
          <Action
            label={
              catalogOpen
                ? t('chatSplit.hideCatalog', 'Hide project chats')
                : t('chatSplit.showCatalog', 'Show project chats')
            }
            onClick={() => useChatSplitStore.getState().update({ catalogOpen: !catalogOpen })}
          >
            <List className="size-3.5" />
          </Action>
          <span className="mr-auto min-w-0 truncate text-xs font-medium">
            {t('chatSplit.title', 'Multi-project workbench')}
          </span>
          {split.panes.length > 4 ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              {t('chatSplit.panelCount', 'Panels: {{count}}', { count: split.panes.length })}
            </span>
          ) : null}
          {[2, 3, 4].map((count) => (
            <Button
              key={count}
              type="button"
              variant={split.panes.length === count ? 'secondary' : 'ghost'}
              size="icon-xs"
              className="[-webkit-app-region:no-drag]"
              aria-label={`${t('chatSplit.panels', 'Panels')}: ${count}`}
              onClick={() => {
                useChatSplitStore.getState().setPaneCount(count)
                focusChatSplitPane(useChatSplitStore.getState().snapshot.focusedPane)
              }}
            >
              {count}
            </Button>
          ))}
          <Action
            label={t('chatSplit.grid', 'Arrange as grid')}
            onClick={() =>
              useChatSplitStore
                .getState()
                .update({ layout: chatSplitGrid(split.panes.map((pane) => pane.id)) })
            }
          >
            <LayoutGrid className="size-3.5" />
          </Action>
          <Action
            label={t('chatSplit.rotate', 'Rotate outer split')}
            onClick={() => {
              if (split.layout.type === 'split') {
                useChatSplitStore.getState().update({
                  layout: {
                    ...split.layout,
                    direction: split.layout.direction === 'horizontal' ? 'vertical' : 'horizontal'
                  }
                })
              }
            }}
          >
            <Rows2 className="size-3.5" />
          </Action>
          <Action
            label={t('chatSplit.exit', 'Exit workbench')}
            onClick={() => useChatSplitStore.getState().update({ enabled: false })}
          >
            <X className="size-3.5" />
          </Action>
          {!rightSidebarOpen && (
            <div
              className="right-sidebar-header-no-drag w-[calc(40px+var(--window-controls-width,0px))] shrink-0"
              aria-hidden
            />
          )}
        </div>
        <div className="relative flex flex-1 min-h-0 min-w-0">
          {catalogOpen ? <ChatSplitCatalog /> : null}
          <PaneSplitTree
            layout={split.layout}
            maximizedLeafId={split.maximizedPane}
            renderLeaf={(id) => <ChatSplitPane id={id} />}
            onResizeStart={() => useAppStore.getState().recordFeatureInteraction('tab-splits')}
            onRatioChange={(path, ratio) =>
              useChatSplitStore.getState().setRatio(path, ratio, split.layout)
            }
          />
        </div>
      </div>
    </ChatSplitDragScope>
  )
}
