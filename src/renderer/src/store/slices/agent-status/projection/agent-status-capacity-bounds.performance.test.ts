import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import * as keyedRecordTransitions from '@/store/record-transitions/keyed-record-transitions'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'

const FIXED_TIME = 1_700_000_000_000

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

// Guards #53209: orphaned paneSleep rows must not bypass MAX_LIVE_AGENT_STATUSES eviction,
// while placed sleeping panes remain visible and are never evicted.
it('bounds orphaned sleeping-pane status rows across N and 10N while keeping placed sleeping panes', () => {
  const measureRetained = (orphanCount: number) => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    const placedTabId = 'tab-placed'
    const placedLeafId = 'leaf-placed'
    const placedKey = `${placedTabId}:${placedLeafId}`
    useAppStore.setState({
      terminalLayoutsByTabId: {
        [placedTabId]: {
          root: { type: 'leaf', leafId: placedLeafId },
          activeLeafId: placedLeafId,
          expandedLeafId: null
        }
      }
    })
    useAppStore
      .getState()
      .setAgentStatus(
        placedKey,
        { state: 'done', prompt: 'done', paneSleep: { ptyId: 'pty-placed' } },
        undefined,
        { updatedAt: FIXED_TIME }
      )
    for (let i = 0; i < orphanCount; i++) {
      const tabId = `tab-orphan-${i}`
      useAppStore
        .getState()
        .setAgentStatus(
          `${tabId}:leaf-0`,
          { state: 'done', prompt: 'done', paneSleep: { ptyId: `pty-orphan-${i}` } },
          undefined,
          { updatedAt: FIXED_TIME + i + 1 }
        )
    }
    const statuses = useAppStore.getState().agentStatusByPaneKey
    return { size: statuses.size, hasPlaced: statuses.has(placedKey) }
  }

  const atN = measureRetained(600)
  const at10N = measureRetained(6_000)

  expect(atN.size).toBeLessThanOrEqual(500)
  expect(at10N.size).toBeLessThanOrEqual(500)
  expect(atN.hasPlaced).toBe(true)
  expect(at10N.hasPlaced).toBe(true)
})

it('retires launch config after an earlier update in the same batch', () => {
  const paneKey = 'tab-batched-retire:leaf-0'
  const launchConfig = { agentArgs: '', agentEnv: {} }

  useAppStore.getState().registerAgentLaunchConfig(paneKey, launchConfig, { agentType: 'claude' })
  useAppStore.getState().transactAgentStatuses((tx) => {
    tx.apply({
      paneKey,
      payload: { state: 'working', prompt: 'start', agentType: 'claude' },
      timing: { updatedAt: FIXED_TIME },
      metadata: { launchConfig }
    })
    tx.apply({
      paneKey,
      payload: { state: 'working', prompt: 'retired', agentType: 'claude' },
      timing: { updatedAt: FIXED_TIME + 1 },
      metadata: { launchConfig: null }
    })
  })

  expect(useAppStore.getState().agentStatusByPaneKey.get(paneKey)?.launchAttested).toBe(false)
  expect(useAppStore.getState().agentLaunchConfigByPaneKey[paneKey]).toBeUndefined()
})

// Guards #53209 perf-scan: evicting a sleeping orphan during a resumable status update
// must materialize sleepingAgentSessionsByPaneKey at most once at R and 10R.
it('materializes sleepingAgentSessionsByPaneKey once per eviction frame across R and 10R', () => {
  const measureMaterializations = (recoveryCount: number) => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    const makeRecovery = (paneKey: string, index: number): SleepingAgentSessionRecord => ({
      paneKey,
      worktreeId: `wt-${index}`,
      agent: 'claude',
      providerSession: {
        key: 'session_id',
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
      },
      prompt: 'done',
      state: 'done',
      capturedAt: FIXED_TIME + index,
      updatedAt: FIXED_TIME + index
    })
    for (let i = 0; i < 500; i++) {
      useAppStore
        .getState()
        .setAgentStatus(
          `tab-sleep-${i}:leaf-0`,
          { state: 'done', prompt: 'done', paneSleep: { ptyId: `pty-sleep-${i}` } },
          undefined,
          { updatedAt: FIXED_TIME + i }
        )
    }
    const rawRecovery: Record<string, SleepingAgentSessionRecord> = {}
    for (let i = 0; i < recoveryCount; i++) {
      const key = i === 0 ? 'tab-sleep-0:leaf-0' : `tab-extra-${i}:leaf-0`
      rawRecovery[key] = makeRecovery(key, i)
    }
    useAppStore.setState({ sleepingAgentSessionsByPaneKey: rawRecovery })
    const incomingKey = 'tab-incoming:leaf-0'
    const replace = keyedRecordTransitions.replaceRecordEntries
    let currentRecovery: object = rawRecovery
    let materializations = 0
    const replaceSpy = vi
      .spyOn(keyedRecordTransitions, 'replaceRecordEntries')
      .mockImplementation((record, entries) => {
        const next = replace(record, entries)
        if (record === currentRecovery) {
          materializations += 1
          currentRecovery = next
        }
        return next
      })
    try {
      useAppStore.getState().setAgentStatus(
        incomingKey,
        { state: 'working', prompt: 'working', agentType: 'claude' },
        undefined,
        { updatedAt: FIXED_TIME + 10_000 },
        { worktreeId: 'wt-incoming' },
        {
          providerSession: {
            key: 'session_id',
            id: '11111111-1111-4111-8111-111111111111'
          }
        }
      )
      const after = useAppStore.getState().sleepingAgentSessionsByPaneKey
      expect(after['tab-sleep-0:leaf-0']).toBeUndefined()
      expect(after[incomingKey]?.paneKey).toBe(incomingKey)
      return materializations
    } finally {
      replaceSpy.mockRestore()
    }
  }

  expect(measureMaterializations(750)).toBe(1)
  expect(measureMaterializations(7_500)).toBe(1)
})
