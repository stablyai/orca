import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  makeStructuredChatTab,
  makeTabGroup,
  makeUnifiedTab
} from '@/store/slices/tabs/tab-group.test-fixture'
import {
  useRunningTerminalCloseConfirmStore,
  type RunningTerminalCloseConfirmRequest
} from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import RunningTerminalCloseDialogSurface from './RunningTerminalCloseDialogSurface'

const worktreeId = 'repo::/fix-login'
const tabs = [
  makeStructuredChatTab({ id: 'front-chat', worktreeId, entityId: 'front', label: 'Fix login' }),
  makeStructuredChatTab({ id: 'other-chat', worktreeId, entityId: 'other', label: 'Add tests' }),
  makeUnifiedTab({ id: 'terminal', worktreeId, groupId: 'g', label: 'Review the release notes' })
]

function surfaceFixture(
  request: Pick<
    RunningTerminalCloseConfirmRequest,
    'terminalTabId' | 'copyKind' | 'agent' | 'chat'
  >,
  activeTabId = 'front-chat'
) {
  return defineFixture({
    width: 640,
    store: {
      activeView: 'terminal',
      activeWorktreeId: worktreeId,
      activeWorkspaceKey: null,
      worktreesByRepo: {
        repo: [
          makeWorktree({
            id: worktreeId,
            repoId: 'repo',
            path: '/fix-login',
            displayName: 'fix-login',
            hostId: 'local'
          })
        ]
      },
      unifiedTabsByWorktree: { [worktreeId]: tabs },
      groupsByWorktree: {
        [worktreeId]: [
          makeTabGroup({ id: 'g', worktreeId, activeTabId, tabOrder: tabs.map((tab) => tab.id) })
        ]
      },
      activeGroupIdByWorktree: { [worktreeId]: 'g' }
    },
    setup: () =>
      // Replace rather than request: fixtures share one page and would queue behind each other.
      useRunningTerminalCloseConfirmStore.setState({
        runningTerminalCloseConfirm: { ...request, worktreeId, requestId: 1, onConfirm: () => {} },
        queuedRequests: []
      }),
    render: () => (
      <div className="h-[320px] bg-background">
        <RunningTerminalCloseDialogSurface />
      </div>
    )
  })
}

export const frontChat = surfaceFixture({
  terminalTabId: 'consent',
  copyKind: 'chat-agent',
  agent: 'claude',
  chat: { tabId: 'front-chat', label: 'Fix login', owner: 'local' }
})

export const backgroundChat = surfaceFixture({
  terminalTabId: 'consent',
  copyKind: 'chat-agent',
  agent: 'claude',
  chat: { tabId: 'other-chat', label: 'Add tests', owner: 'local' }
})

const terminal = { terminalTabId: 'terminal', copyKind: 'agent', agent: 'claude' } as const
export const frontTerminal = surfaceFixture(terminal, 'terminal')
export const backgroundTerminal = surfaceFixture(terminal)
