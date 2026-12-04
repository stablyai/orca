// @vitest-environment happy-dom
import { useEffect } from 'react'
import { DndContext, useDndContext } from '@dnd-kit/core'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BotAvatar } from '@/components/bots/BotAvatar'
import BrowserTab from '@/components/tab-bar/browser-tabs/BrowserTab'
import EditorFileTab from '@/components/tab-bar/editor-tabs/EditorFileTab'
import SortableTab from '@/components/tab-bar/terminal-tabs/SortableTab'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import type { Bot } from '../../../../../shared/bot-types'
import { chatPaneAddressTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import TabDragPreview from './TabDragPreview'
import { isTabDragData, type TabDragItemData } from './tab-drag-data'

const WORKTREE_ID = 'folder:fw-bot-drag-test'
const GROUP_ID = 'group-bot-drag-test'
const noop = (): void => {}

const TEST_BOT: Bot = {
  id: 'bot-drag-test',
  name: 'Release helper',
  hostId: 'local',
  folder: 'release-helper',
  folderWorkspaceId: 'fw-bot-drag-test',
  agent: 'claude',
  avatar: 'mascot:A1',
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'bot-home-session',
  createdAt: 1,
  updatedAt: 1
}

function DragDataProbe({
  tabId,
  onCapture
}: {
  tabId: string
  onCapture: (data: TabDragItemData | null) => void
}): null {
  const { droppableContainers } = useDndContext()
  useEffect(() => {
    const raw = droppableContainers.get(tabId)?.data.current
    onCapture(isTabDragData(raw) ? raw : null)
  })
  return null
}

describe('TabDragPreview leading icon matches resting tab', () => {
  const initialState = useAppStore.getState()

  beforeEach(() => {
    useAppStore.setState(initialState, true)
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialState, true)
  })

  it('uses the bot avatar and status glyph instead of the underlying model icon for a bot chat', () => {
    const sessionId = 'bot-side-session-42'
    const tabId = `structured-agent-session-${sessionId}`
    const statusTabId = chatPaneAddressTabId(sessionId)

    useAppStore
      .getState()
      .setAgentStatus(
        `${statusTabId}:0`,
        { agentType: 'claude', state: 'done', prompt: 'Greeting and chat introduction' },
        undefined,
        undefined,
        { worktreeId: WORKTREE_ID, tabId: statusTabId }
      )
    useAppStore.setState({ unreadTerminalTabs: {}, unreadAgentCompletionPanes: {} })

    let capturedDrag: TabDragItemData | null = null

    const tabView = render(
      <TooltipProvider>
        <DndContext>
          <SortableTab
            tab={{
              id: tabId,
              worktreeId: WORKTREE_ID,
              title: 'Greeting and chat introduction',
              customTitle: null,
              color: null
            }}
            agent="claude"
            unifiedTabId={tabId}
            groupId={GROUP_ID}
            tabCount={2}
            hasTabsToRight={false}
            hasTabsToLeft={true}
            isActive={false}
            isPinned={false}
            isExpanded={false}
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onSetCustomTitle={noop}
            onSetTabColor={noop}
            onTogglePin={noop}
            onToggleExpand={noop}
            nativeChat={{ sessionId, agent: 'claude' }}
            identityIcon={<BotAvatar bot={TEST_BOT} className="size-3 rounded-[3px] text-3xs" />}
            dragData={{
              kind: 'tab',
              worktreeId: WORKTREE_ID,
              groupId: GROUP_ID,
              unifiedTabId: tabId,
              visibleTabId: tabId,
              tabType: 'agent-session',
              label: 'Greeting and chat introduction'
            }}
          />
          <DragDataProbe tabId={tabId} onCapture={(data) => (capturedDrag = data)} />
        </DndContext>
      </TooltipProvider>
    )

    const tabRoot = tabView.container.querySelector('[data-testid="sortable-tab"]')
    const tabAvatarSrc = tabRoot?.querySelector('img')?.getAttribute('src')
    const tabStatus = tabRoot
      ?.querySelector('[data-testid="tab-agent-activity-indicator"]')
      ?.getAttribute('data-agent-activity-status')

    expect(tabAvatarSrc).toBeTruthy()
    expect(tabStatus).toBe('done')
    expect(tabRoot?.querySelector('[data-agent-icon]')).toBeNull()
    expect(capturedDrag).not.toBeNull()

    const previewView = render(
      <TooltipProvider>
        <TabDragPreview drag={capturedDrag!} />
      </TooltipProvider>
    )
    const previewRoot = previewView.container.querySelector('[data-testid="tab-drag-preview"]')

    expect(previewRoot?.querySelector('img')?.getAttribute('src')).toBe(tabAvatarSrc)
    expect(
      previewRoot
        ?.querySelector('[data-testid="tab-agent-activity-indicator"]')
        ?.getAttribute('data-agent-activity-status')
    ).toBe('done')
    expect(previewRoot?.querySelector('[data-agent-icon]')).toBeNull()
  })

  it('reuses the resting icon for plain shell terminal, agent chat, browser favicon, and simulator tabs', () => {
    const captured = new Map<string, TabDragItemData>()
    const faviconUrl = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>'

    render(
      <TooltipProvider>
        <DndContext>
          <SortableTab
            tab={{
              id: 'term-zsh',
              worktreeId: WORKTREE_ID,
              title: 'zsh',
              customTitle: null,
              color: null,
              shellOverride: '/bin/zsh'
            }}
            agent={null}
            unifiedTabId="u-term-zsh"
            groupId={GROUP_ID}
            tabCount={4}
            hasTabsToRight={true}
            hasTabsToLeft={false}
            isActive={true}
            isPinned={false}
            isExpanded={false}
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onSetCustomTitle={noop}
            onSetTabColor={noop}
            onTogglePin={noop}
            onToggleExpand={noop}
            dragData={{
              kind: 'tab',
              worktreeId: WORKTREE_ID,
              groupId: GROUP_ID,
              unifiedTabId: 'u-term-zsh',
              visibleTabId: 'term-zsh',
              tabType: 'terminal',
              label: 'zsh'
            }}
          />
          <DragDataProbe
            tabId="term-zsh"
            onCapture={(data) => {
              if (data) {
                captured.set('term-zsh', data)
              }
            }}
          />

          <SortableTab
            tab={{
              id: 'chat-claude',
              worktreeId: WORKTREE_ID,
              title: 'Refactor auth',
              customTitle: null,
              color: null
            }}
            agent="claude"
            unifiedTabId="chat-claude"
            groupId={GROUP_ID}
            tabCount={4}
            hasTabsToRight={true}
            hasTabsToLeft={true}
            isActive={false}
            isPinned={false}
            isExpanded={false}
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onSetCustomTitle={noop}
            onSetTabColor={noop}
            onTogglePin={noop}
            onToggleExpand={noop}
            nativeChat={{ sessionId: 'plain-agent-session', agent: 'claude' }}
            dragData={{
              kind: 'tab',
              worktreeId: WORKTREE_ID,
              groupId: GROUP_ID,
              unifiedTabId: 'chat-claude',
              visibleTabId: 'chat-claude',
              tabType: 'agent-session',
              label: 'Refactor auth'
            }}
          />
          <DragDataProbe
            tabId="chat-claude"
            onCapture={(data) => {
              if (data) {
                captured.set('chat-claude', data)
              }
            }}
          />

          <BrowserTab
            tab={{
              id: 'browser-1',
              worktreeId: WORKTREE_ID,
              url: 'https://example.com',
              title: 'Example Docs',
              loading: false,
              faviconUrl,
              canGoBack: false,
              canGoForward: false,
              loadError: null,
              createdAt: 1
            }}
            isActive={false}
            isPinned={false}
            hasTabsToRight={true}
            hasTabsToLeft={true}
            tabCount={4}
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onTogglePin={noop}
            dragData={{
              kind: 'tab',
              worktreeId: WORKTREE_ID,
              groupId: GROUP_ID,
              unifiedTabId: 'u-browser-1',
              visibleTabId: 'browser-1',
              tabType: 'browser',
              label: 'Example Docs'
            }}
          />
          <DragDataProbe
            tabId="browser-1"
            onCapture={(data) => {
              if (data) {
                captured.set('browser-1', data)
              }
            }}
          />

          <EditorFileTab
            file={{
              id: 'sim-1',
              tabId: 'sim-1',
              filePath: 'iPhone 16',
              relativePath: 'iPhone 16',
              worktreeId: WORKTREE_ID,
              language: 'simulator',
              isPreview: false,
              isDirty: false,
              mode: 'edit'
            }}
            isActive={false}
            isPinned={false}
            hasTabsToRight={false}
            hasTabsToLeft={true}
            tabCount={4}
            gitStatus={null}
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onCloseAll={noop}
            onMakePermanent={noop}
            onTogglePin={noop}
            dragData={{
              kind: 'tab',
              worktreeId: WORKTREE_ID,
              groupId: GROUP_ID,
              unifiedTabId: 'sim-1',
              visibleTabId: 'sim-1',
              tabType: 'simulator',
              label: 'iPhone 16'
            }}
          />
          <DragDataProbe
            tabId="sim-1"
            onCapture={(data) => {
              if (data) {
                captured.set('sim-1', data)
              }
            }}
          />
        </DndContext>
      </TooltipProvider>
    )

    const shellPreview = render(
      <TooltipProvider>
        <TabDragPreview drag={captured.get('term-zsh')!} />
      </TooltipProvider>
    )
    expect(shellPreview.container.querySelector('[data-shell-icon="/bin/zsh"]')).not.toBeNull()

    const agentPreview = render(
      <TooltipProvider>
        <TabDragPreview drag={captured.get('chat-claude')!} />
      </TooltipProvider>
    )
    expect(agentPreview.container.querySelector('[data-agent-icon="claude"]')).not.toBeNull()

    const browserPreview = render(
      <TooltipProvider>
        <TabDragPreview drag={captured.get('browser-1')!} />
      </TooltipProvider>
    )
    expect(browserPreview.container.querySelector('img')?.getAttribute('src')).toBe(faviconUrl)

    const simPreview = render(
      <TooltipProvider>
        <TabDragPreview drag={captured.get('sim-1')!} />
      </TooltipProvider>
    )
    expect(simPreview.container.querySelector('.lucide-smartphone')).not.toBeNull()
  })
})
