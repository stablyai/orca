// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'

const m = vi.hoisted(() => ({
  requestNativeChatComposerFocus: vi.fn(),
  revealWorkspaceSurface: vi.fn(),
  activateTab: vi.fn(),
  focusGroup: vi.fn(),
  setActiveTabType: vi.fn(),
  state: {} as Record<string, unknown>
}))

vi.mock('@/store/terminals/mounting/background-terminal-worktree-mount', () => ({ requestBackgroundTerminalWorktreeMount: vi.fn() }))
vi.mock('@/components/terminal-pane/layout/split/TerminalSplitNotice', () => ({ notifyEqualizedTerminalSplit: vi.fn() }))
vi.mock('@/components/terminal-pane/layout/split/terminal-pane-split-request-routing', () => ({
  dispatchTerminalPaneSplitRequest: vi.fn(),
  queueTerminalPaneSplitRequest: vi.fn()
}))
vi.mock('@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry', () => ({
  hasRegisteredRuntimeTerminalTab: vi.fn()
}))
vi.mock('@/lib/workspace/tabs/activate-tab-and-focus-pane', () => ({ activateTabAndFocusPane: vi.fn() }))
vi.mock('../../../store/index', () => ({ useAppStore: { getState: () => m.state } }))
vi.mock('../browser/browser-session-tab-target', () => ({ resolveBrowserSessionTabTarget: () => null }))
vi.mock('@/lib/workspace/activation/workspace-surface-reveal', () => ({
  revealWorkspaceSurface: m.revealWorkspaceSurface
}))
vi.mock('@/components/sidebar/workspace-board/surface/useWorkspaceBoardPanel', () => ({
  CLOSE_WORKSPACE_BOARD_EVENT: 'close-workspace-board'
}))
vi.mock('@/lib/bots/workspaces/bot-workspace', () => ({ isBotPage: () => true }))
vi.mock('@/components/native-chat/pane/ownership/native-chat-view-memory', () => ({ writeNativeChatViewMemory: vi.fn() }))
vi.mock('@/lib/bot-group-catalog', () => ({ roomTab: vi.fn(), roomTabIsElsewhere: vi.fn() }))
vi.mock('@/lib/bot-group-catalog-snapshot', () => ({ readBotGroupsOnHost: () => [] }))
vi.mock('@/lib/bot-group-room-history', () => ({ botGroupRoomOfRow: vi.fn() }))
vi.mock('@/store/slices/tabs/active-tab-selection', () => ({ selectFrontTab: vi.fn() }))
vi.mock('@/store/slices/ui/start-page-state', () => ({ selectStartPageShown: () => false }))
vi.mock('@/hooks/ipc-events/terminal/terminal-command-state', () => ({ focusTerminalInitiatedTab: vi.fn() }))
vi.mock('./terminal-pane-title-ipc-bridge', () => ({ applyRuntimePaneTitle: vi.fn() }))
vi.mock('@/runtime/native-chat/local-sessions/local-structured-session-owner', () => ({
  LOCAL_STRUCTURED_SESSION_OWNER: 'local'
}))
vi.mock('@/lib/text-input/focus/editable-focus-preservation', () => ({
  endSidebarListKeyboardNavigation: vi.fn()
}))
vi.mock('@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent', () => ({
  recordWebSessionFocusIntent: vi.fn(),
  resolveWebSessionVisibleTabId: vi.fn()
}))
vi.mock('@/lib/text-input/focus/native-chat-composer-focus-intent', () => ({
  requestNativeChatComposerFocus: m.requestNativeChatComposerFocus
}))

import { registerTerminalUiRoutingIpcBridge } from './terminal-ui-routing-ipc-bridge'

const WT = 'bot-home'
const CHAT_TAB: Tab = {
  id: 'chat-tab',
  entityId: 'chat-session',
  groupId: 'group',
  worktreeId: WT,
  contentType: 'agent-session',
  label: 'chat',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
}

let focusEditorTab: (request: { tabId: string; worktreeId: string; userInitiated?: boolean }) => void

beforeEach(() => {
  m.requestNativeChatComposerFocus.mockClear()
  m.activateTab.mockClear()
  m.state.unifiedTabsByWorktree = { [WT]: [CHAT_TAB] }
  m.state.activeWorktreeId = WT
  m.state.focusGroup = m.focusGroup
  m.state.activateTab = m.activateTab
  m.state.setActiveTabType = m.setActiveTabType
  vi.stubGlobal('window', {
    api: {
      ui: {
        onSplitTerminal: () => () => {},
        onRenameTerminal: () => () => {},
        onFocusTerminal: () => () => {},
        onFocusEditorTab: (listener: typeof focusEditorTab) => {
          focusEditorTab = listener
          return () => {}
        }
      }
    }
  })
  registerTerminalUiRoutingIpcBridge([])
})

it('focuses the active chat composer when a host focus request reselects its existing tab', () => {
  focusEditorTab({ tabId: CHAT_TAB.id, worktreeId: WT, userInitiated: true })
  expect(m.activateTab).toHaveBeenCalledWith(CHAT_TAB.id)
  expect(m.requestNativeChatComposerFocus).toHaveBeenCalledWith(CHAT_TAB.id)
})

it('leaves focus alone for a host focus request that is not user initiated', () => {
  focusEditorTab({ tabId: CHAT_TAB.id, worktreeId: WT })
  expect(m.activateTab).toHaveBeenCalledWith(CHAT_TAB.id)
  expect(m.requestNativeChatComposerFocus).not.toHaveBeenCalled()
})
