import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotificationDispatchRequest } from '../../../../../shared/notifications/notification-settings-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => store.getState() }
}))
vi.mock('@/lib/notifications/desktop-notification-sound', () => ({
  playDesktopNotificationSound: vi.fn(async () => false)
}))
vi.mock('@/lib/notifications/blocked-notification-fallback', () => ({
  showBlockedNotificationFallbackToast: vi.fn()
}))

const store = createTestStore()
const { dispatchTerminalNotification } = await import('./dispatch-terminal-notification')

const WORKSPACE = 'repo1::/tmp/wt'
const OTHER_WORKSPACE = 'repo1::/tmp/other'
const LEAF = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = `tab-1:${LEAF}`
const NOW = 1_700_000_000_000

const dispatched: NotificationDispatchRequest[] = []

function seed(agentState: 'done' | 'blocked', unreadOnlyWhenAgentNeedsInput: boolean): void {
  store.setState({
    repos: [TEST_REPO],
    worktreesByRepo: {
      repo1: [
        makeWorktree({ id: WORKSPACE, repoId: 'repo1' }),
        makeWorktree({ id: OTHER_WORKSPACE, repoId: 'repo1' })
      ]
    },
    activeWorktreeId: OTHER_WORKSPACE,
    tabsByWorktree: {
      [WORKSPACE]: [
        makeTab({
          id: 'tab-1',
          ptyId: 'pty-1',
          worktreeId: WORKSPACE,
          title: 'codex'
        })
      ]
    },
    ptyIdsByTabId: { 'tab-1': ['pty-1'] },
    terminalLayoutsByTabId: {
      'tab-1': {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: 'pty-1' }
      }
    },
    agentStatusByPaneKey: acceptedAgentStatuses([
      [
        PANE_KEY,
        {
          state: agentState,
          prompt: 'ship it',
          updatedAt: NOW,
          stateStartedAt: NOW,
          agentType: 'codex',
          paneKey: PANE_KEY,
          terminalTitle: 'codex',
          stateHistory: [],
          lastAssistantMessage: 'Done.'
        }
      ]
    ]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only fields read.
    settings: {
      experimentalTerminalAttention: true,
      notifications: { unreadOnlyWhenAgentNeedsInput }
    } as GlobalSettings
  })
}

describe('dispatchTerminalNotification with unread only when an agent needs input', () => {
  beforeEach(() => {
    // Agent snapshots count as fresh only relative to the clock.
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    dispatched.length = 0
    vi.stubGlobal('window', {
      api: {
        notifications: {
          dispatch: async (request: NotificationDispatchRequest) => {
            dispatched.push(request)
            return { delivered: true }
          }
        }
      }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function finishTurn(agentState: 'done' | 'blocked'): boolean {
    return dispatchTerminalNotification(WORKSPACE, {
      source: 'agent-task-complete',
      terminalTitle: 'codex',
      paneKey: PANE_KEY,
      agentStatusSnapshot: {
        state: agentState,
        prompt: 'ship it',
        agentType: 'codex',
        stateStartedAt: NOW
      }
    })
  }

  it('notifies about a finished turn but leaves the workspace read', () => {
    seed('done', true)

    expect(finishTurn('done')).toBe(true)
    expect(dispatched).toHaveLength(1)
    expect(store.getState().worktreesByRepo.repo1?.[0]?.isUnread).toBe(false)
  })

  it('marks the workspace unread when the turn ends on a prompt', () => {
    seed('blocked', true)

    expect(finishTurn('blocked')).toBe(true)
    expect(store.getState().worktreesByRepo.repo1?.[0]?.isUnread).toBe(true)
  })

  it('marks the workspace unread for a finished turn while the setting is off', () => {
    seed('done', false)

    expect(finishTurn('done')).toBe(true)
    expect(store.getState().worktreesByRepo.repo1?.[0]?.isUnread).toBe(true)
  })
})
