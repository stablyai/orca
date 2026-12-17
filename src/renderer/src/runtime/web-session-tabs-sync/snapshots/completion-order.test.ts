import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { resetAgentHookCompletionNotificationCoordinators } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import type { TerminalNotificationEvent } from '@/components/terminal-pane/notifications/dispatch-terminal-notification'
import { ENV, LEAF_ID, NOW, WT, makeSnapshot } from '../testing/web-session-tabs-sync.test-fixture'
import { createWebSessionTabsSnapshotPatch } from './snapshot-api'
import { applyWebSessionTabsStorePatch } from './store-patch'

const notifications = vi.hoisted((): string[] => [])
vi.mock(
  '@/components/terminal-pane/notifications/dispatch-terminal-notification',
  async (actual) => ({
    ...(await actual<object>()),
    dispatchTerminalNotification: (_id: string, event: TerminalNotificationEvent) => {
      notifications.push(event.agentStatusSnapshot?.state ?? 'unknown')
      return true
    }
  })
)

function commit(tabId: string, state: 'working' | 'done', turnCompletedAt?: number): void {
  const now = Date.now()
  const snapshot = makeSnapshot(
    [
      {
        type: 'terminal',
        id: `${tabId}::${LEAF_ID}`,
        title: 'Claude Code',
        parentTabId: tabId,
        leafId: LEAF_ID,
        isActive: true,
        status: 'ready',
        terminal: 'term_agent',
        turnCompletedAt,
        agentStatus: {
          paneKey: `${tabId}:${LEAF_ID}`,
          worktreeId: WT,
          terminalHandle: 'term_agent',
          state,
          prompt: 'build it',
          agentType: 'claude',
          stateStartedAt: turnCompletedAt ? NOW : now,
          updatedAt: now,
          stateHistory: []
        }
      }
    ],
    { snapshotVersion: now - NOW + 1 }
  )
  applyWebSessionTabsStorePatch(
    createWebSessionTabsSnapshotPatch(snapshot, ENV),
    { frames: [] },
    snapshot,
    now !== NOW
  )
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  notifications.length = 0
  useAppStore.setState({ settings: createGlobalSettingsFixture() })
  resetAgentHookCompletionNotificationCoordinators()
})
afterEach(() => {
  resetAgentHookCompletionNotificationCoordinators()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.useRealTimers()
})

it('a stamped working row sees the seed from the preceding commit in the same turn', () => {
  commit('seed', 'working')
  vi.advanceTimersByTime(75)
  commit('seed', 'working', NOW + 75)
  expect(notifications).toEqual(['done'])
})

it('a new turn cannot cancel a finish that went quiet while imports were pending', async () => {
  commit('quiet', 'working')
  vi.advanceTimersByTime(75)
  commit('quiet', 'done')
  // Do not let any import settle until the clock reaches 500 ms.
  vi.advanceTimersByTime(425)
  await vi.dynamicImportSettled()
  await vi.advanceTimersByTimeAsync(1275)
  commit('quiet', 'working')
  expect(notifications).toEqual(['done'])
})
