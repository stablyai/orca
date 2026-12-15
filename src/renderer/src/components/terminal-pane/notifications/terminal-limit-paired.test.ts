import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { AGENT_DONE_QUIET_MS } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import { resetAgentCompletionIdentityStoreForTest } from '../agent-completion/agent-completion-identity-store'
import {
  resetAgentHookCompletionNotificationCoordinators,
  syncAgentHookCompletionNotificationSettings
} from '../agent-completion/hook-lane/agent-hook-completion-notifications'
import {
  makeSnapshot,
  ENV,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { applyWebSessionTabsStorePatch } from '@/runtime/web-session-tabs-sync/snapshots/store-patch'
import { createWebSessionTabsSnapshotPatch } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'

const { rpc, delivery } = vi.hoisted(() => ({ rpc: vi.fn(), delivery: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/attention/agent-attention-notification-delivery', () => ({
  deliverAgentAttentionNotification: delivery,
  readAgentAttentionNotificationSound: () => undefined
}))
const now = 1800000000000
const tabId = 'tab-failure'
const leafId = '11111111-1111-4111-8111-111111111111'
const paneKey = `${tabId}:${leafId}`
const worktreeId = 'wt-limit'
const unread = vi.fn()
const reasonText =
  "Switched accounts, but couldn't confirm the session continued. Open it to check."
const verdict = {
  status: 'deliver',
  reasonText,
  failure: { kind: 'usageLimitReached' },
  mobileDeliveredByHost: true
}
beforeEach(() => {
  vi.useFakeTimers().setSystemTime(now)
  vi.clearAllMocks()
  resetWebSessionTabsSyncTestState()
  useAppStore.setState({
    settings: getDefaultSettings('/home/test'),
    markAgentAttentionUnread: unread
  })
  resetAgentHookCompletionNotificationCoordinators()
})
afterEach(() => {
  resetAgentHookCompletionNotificationCoordinators()
  resetAgentCompletionIdentityStoreForTest()
  useAppStore.getState().dropAgentStatus(paneKey)
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.useRealTimers()
})

function frame(state: 'working' | 'done', version: number, live: boolean) {
  const at = state === 'working' ? now - 2000 : now
  const snapshot = makeSnapshot(
    [
      {
        id: `${tabId}::${leafId}`,
        type: 'terminal',
        title: 'Background',
        parentTabId: tabId,
        leafId,
        isActive: false,
        status: 'ready',
        terminal: 'stale-b',
        ...(state === 'done' ? { turnCompletedAt: now } : {}),
        agentStatus: {
          state,
          agentType: 'codex',
          prompt: 'work',
          paneKey,
          worktreeId,
          updatedAt: at,
          stateStartedAt: at,
          stateHistory: [],
          ...(state === 'done'
            ? {
                turnEndedAt: now - 1,
                mainAgent: {
                  state: 'done' as const,
                  stateStartedAt: now,
                  outcome: 'failure' as const
                }
              }
            : {})
        }
      }
    ],
    { worktree: worktreeId, snapshotVersion: version }
  )
  applyWebSessionTabsStorePatch(
    createWebSessionTabsSnapshotPatch(snapshot, ENV),
    {
      frames: [
        {
          environmentId: ENV,
          worktreeId,
          source: snapshot,
          decision: { apply: true, settlesHostMirror: true }
        }
      ]
    },
    snapshot,
    live
  )()
}
it.each(['deliver', 'close', 'hydrate'])(
  'routes only a paired live failure through the host (%s)',
  async (mode) => {
    const pending = Promise.withResolvers<unknown>()
    rpc.mockReturnValueOnce(pending.promise)
    frame('working', 1, false)
    frame('done', 2, mode !== 'hydrate')
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS - 1)
    expect(rpc).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    if (mode === 'hydrate') {
      expect(rpc).not.toHaveBeenCalled()
      rpc.mockReset()
      return
    }
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      { kind: 'environment', environmentId: ENV },
      'terminal.limitSwitchStatus',
      { worktreeId, paneKey, stateStartedAt: now, turnEndedAt: now - 1 },
      expect.objectContaining({ background: true })
    )
    if (mode === 'close') {
      useAppStore.setState({ tabsByWorktree: {} })
      syncAgentHookCompletionNotificationSettings()
      expect(rpc.mock.calls[0][3].signal.aborted).toBe(true)
    }
    pending.resolve(verdict)
    await vi.advanceTimersByTimeAsync(0)
    if (mode === 'close') {
      expect(delivery).not.toHaveBeenCalled()
      return
    }
    expect(delivery).toHaveBeenCalledTimes(1)
    expect(delivery.mock.calls[0][0]).not.toHaveProperty('agentPtyId')
    expect(delivery.mock.calls[0][0]).toMatchObject({
      agentFailureReason: reasonText,
      mobileDeliveredByHost: true,
      agentStateStartedAt: now,
      agentTurnEndedAt: now - 1
    })
    frame('done', 3, false)
    await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(delivery).toHaveBeenCalledTimes(1)
  }
)
