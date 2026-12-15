import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { AGENT_DONE_QUIET_MS } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import { resetAgentCompletionIdentityStoreForTest } from '../agent-completion/agent-completion-identity-store'
import {
  observeAgentHookCompletionForNotification,
  resetAgentHookCompletionNotificationCoordinators,
  syncAgentHookCompletionNotificationSettings
} from '../agent-completion/hook-lane/agent-hook-completion-notifications'
import type { AgentCompletionStatusSnapshot } from '../agent-completion/agent-completion-coordinator-types'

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
const failure: AgentCompletionStatusSnapshot = {
  state: 'done',
  agentType: 'claude',
  prompt: 'original',
  stateStartedAt: now,
  turnEndedAt: now - 1,
  mainAgent: { state: 'done', stateStartedAt: now, outcome: 'failure' }
}

beforeEach(() => {
  vi.useFakeTimers().setSystemTime(now)
  vi.clearAllMocks()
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

function admit(paired: boolean, liveHook = true) {
  const ptyId = paired ? toRemoteRuntimePtyId('original', 'env-1') : 'original'
  useAppStore.setState({
    tabsByWorktree: { [worktreeId]: [makeTab({ id: tabId, worktreeId, ptyId })] },
    ptyIdsByTabId: { [tabId]: [ptyId] },
    terminalLayoutsByTabId: {
      [tabId]: {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: { [leafId]: ptyId }
      }
    }
  })
  const observe = (payload: AgentCompletionStatusSnapshot) =>
    observeAgentHookCompletionForNotification({ worktreeId, paneKey, payload, liveHook })
  observe({ state: 'working', agentType: 'claude', prompt: 'original', stateStartedAt: now - 2000 })
  observe(failure)
  expect(rpc).not.toHaveBeenCalled()
  return ptyId
}

function replay() {
  useAppStore.getState().setAgentStatus(
    paneKey,
    {
      agentType: 'claude',
      state: 'done',
      prompt: 'replayed',
      observation: {
        origin: 'launch',
        authorityId: 'launch',
        incarnation: 2,
        revision: 1,
        observedAt: now
      }
    },
    undefined,
    { updatedAt: now, stateStartedAt: now }
  )
}

for (const paired of [false, true]) {
  const host = paired ? 'paired' : 'local'
  it.each(['launch', 'binding'])(
    `releases the original ${host} hook once across a %s replacement`,
    async (mode) => {
      const ptyId = admit(paired)
      if (mode === 'launch') {
        replay()
        observeAgentHookCompletionForNotification({
          worktreeId,
          paneKey,
          payload: { ...failure, prompt: 'restated' },
          liveHook: false
        })
      } else {
        useAppStore.setState({ ptyIdsByTabId: { [tabId]: ['replacement'] } })
      }
      rpc.mockResolvedValueOnce(verdict)
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS - 1)
      expect(rpc).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(rpc).toHaveBeenCalledExactlyOnceWith(
        paired ? { kind: 'environment', environmentId: 'env-1' } : { kind: 'local' },
        'terminal.limitSwitchStatus',
        { worktreeId, paneKey, ptyId: 'original', stateStartedAt: now, turnEndedAt: now - 1 },
        expect.objectContaining({ background: true })
      )
      expect(delivery).toHaveBeenCalledTimes(1)
      expect(delivery.mock.calls[0][0]).toMatchObject({
        paneKey,
        worktreeId,
        agentPtyId: ptyId,
        agentPrompt: 'original',
        agentStateStartedAt: now,
        agentTurnEndedAt: now - 1,
        agentFailure: verdict.failure,
        agentFailureReason: reasonText,
        ...(paired ? { mobileDeliveredByHost: true } : { localLimitSwitchMatched: true })
      })
      expect(unread).toHaveBeenCalledTimes(1)
    }
  )

  it.each(['close', 'dispose', 'work', 'read', 'mute', 'suppressed', 'unmatched'])(
    `holds the ${host} alert through %s`,
    async (mode) => {
      const pending = Promise.withResolvers<unknown>()
      rpc.mockReturnValueOnce(pending.promise)
      admit(paired)
      await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS)
      expect(rpc).toHaveBeenCalledTimes(1)
      const signal = rpc.mock.calls[0][3].signal
      expect(unread).not.toHaveBeenCalled()
      if (mode === 'close') {
        useAppStore.setState({ ptyIdsByTabId: {} })
        syncAgentHookCompletionNotificationSettings()
        expect(signal.aborted).toBe(false)
        useAppStore.setState({ tabsByWorktree: {} })
        syncAgentHookCompletionNotificationSettings()
      }
      if (mode === 'dispose') {
        resetAgentHookCompletionNotificationCoordinators()
      }
      if (mode === 'work') {
        useAppStore
          .getState()
          .setAgentStatus(paneKey, { state: 'working', agentType: 'claude', prompt: 'new' })
      }
      if (mode === 'read') {
        useAppStore.setState({ acknowledgedAgentsByPaneKey: { [paneKey]: now + 1 } })
      }
      if (mode === 'mute') {
        useAppStore.setState({ notificationsMutedByWorktree: { [worktreeId]: true } })
      }
      if (mode === 'unmatched') {
        replay()
      }
      if (['close', 'dispose', 'work'].includes(mode)) {
        expect(signal.aborted).toBe(true)
      }
      pending.resolve(['suppressed', 'unmatched'].includes(mode) ? { status: mode } : verdict)
      await vi.advanceTimersByTimeAsync(0)
      expect(delivery).not.toHaveBeenCalled()
      expect(unread).toHaveBeenCalledTimes(mode === 'mute' ? 1 : 0)
    }
  )
}

it('keeps a genuine launch restatement silent without a verdict lookup', async () => {
  admit(false, false)
  replay()
  await vi.advanceTimersByTimeAsync(AGENT_DONE_QUIET_MS)
  expect(rpc).not.toHaveBeenCalled()
  expect(delivery).not.toHaveBeenCalled()
  expect(unread).not.toHaveBeenCalled()
})
