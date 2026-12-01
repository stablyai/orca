import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import * as keyedRecordTransitions from '@/store/record-transitions/keyed-record-transitions'
import {
  decodeAgentSubagentsField,
  normalizeAgentSubagentsField,
  normalizeAuthoritativeAgentSubagents
} from '../../../../../../shared/agent-status/contracts/agent-status-subagent-snapshot'
import { projectAgentChildWorkLegacySubagents } from '../../../../../../shared/agent-status/child-work/agent-status-child-work-projection'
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

// Guards #53209: per-pane legacy subagent snapshots stay bounded at O(1) across N and 10N inputs.
it('caps normalized, decoded, and projected legacy subagent arrays across N and 10N inputs', () => {
  const makeWireSubagents = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `sub-${i}`,
      state: 'working' as const,
      startedAt: FIXED_TIME + i
    }))
  const makeCandidates = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      providerId: `sub-${i}`,
      kind: 'agent' as const,
      state: 'working' as const,
      membership: 'live' as const,
      firstObservedAt: FIXED_TIME + i,
      stoppable: true
    }))

  const normN = normalizeAgentSubagentsField(makeWireSubagents(100))
  const norm10N = normalizeAgentSubagentsField(makeWireSubagents(1_000))
  const authN = normalizeAuthoritativeAgentSubagents(makeWireSubagents(100))
  const decN = decodeAgentSubagentsField(makeWireSubagents(100))
  const dec10N = decodeAgentSubagentsField(makeWireSubagents(1_000))
  const projN = projectAgentChildWorkLegacySubagents(makeCandidates(100))
  const proj10N = projectAgentChildWorkLegacySubagents(makeCandidates(1_000))

  expect(normN?.length).toBe(64)
  expect(norm10N?.length).toBe(64)
  expect(authN?.length).toBe(100)
  expect(decN?.length).toBe(64)
  expect(dec10N?.length).toBe(64)
  expect(projN?.length).toBe(64)
  expect(proj10N?.length).toBe(64)

  const withLateWaiting = [
    ...makeWireSubagents(80),
    { id: 'sub-waiting-80', state: 'waiting' as const, startedAt: FIXED_TIME + 80 }
  ]
  const normWaiting = normalizeAgentSubagentsField(withLateWaiting)
  const decWaiting = decodeAgentSubagentsField(withLateWaiting)
  expect(normWaiting?.length).toBe(64)
  expect(normWaiting?.some((child) => child.id === 'sub-waiting-80')).toBe(true)
  expect(decWaiting?.length).toBe(64)
  expect(decWaiting?.some((child) => child.id === 'sub-waiting-80')).toBe(true)
})

// Guards #53209: batched transactAgentStatuses updates must read previousEntry before mutating
// the pending map so retiresLaunch still clears agentLaunchConfigByPaneKey.
it('retires registered launch config during batched transactAgentStatuses updates', () => {
  const paneKey = 'tab-batched-retire:leaf-0'
  const launchConfig = { agentArgs: '', agentEnv: {} }
  useAppStore.getState().registerAgentLaunchConfig(paneKey, launchConfig, { agentType: 'claude' })
  useAppStore
    .getState()
    .setAgentStatus(
      paneKey,
      { state: 'working', prompt: 'start', agentType: 'claude' },
      undefined,
      { updatedAt: FIXED_TIME },
      undefined,
      { launchConfig }
    )
  expect(paneKey in useAppStore.getState().agentLaunchConfigByPaneKey).toBe(true)

  useAppStore.getState().transactAgentStatuses((tx) =>
    tx.apply({
      paneKey,
      payload: { state: 'working', prompt: 'retired', agentType: 'claude' },
      timing: { updatedAt: FIXED_TIME + 1 },
      metadata: { launchConfig: null }
    })
  )

  expect(paneKey in useAppStore.getState().agentLaunchConfigByPaneKey).toBe(false)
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
    let enumerations = 0
    let entryReads = 0
    const trackedRecovery = new Proxy(rawRecovery, {
      ownKeys(target) {
        enumerations += 1
        return Reflect.ownKeys(target)
      },
      get(target, prop) {
        entryReads += 1
        return typeof prop === 'string' ? target[prop] : undefined
      }
    })
    useAppStore.setState({ sleepingAgentSessionsByPaneKey: trackedRecovery })
    enumerations = 0
    entryReads = 0

    const incomingKey = 'tab-incoming:leaf-0'
    const originalReplaceRecordEntries = keyedRecordTransitions.replaceRecordEntries
    const sleepingLineage = new Set<object>([trackedRecovery])
    let replaceCalls = 0
    const replaceSpy = vi
      .spyOn(keyedRecordTransitions, 'replaceRecordEntries')
      .mockImplementation((record, entries) => {
        const result = originalReplaceRecordEntries(record, entries)
        if (sleepingLineage.has(record)) {
          replaceCalls += 1
          sleepingLineage.add(result)
        }
        return result
      })
    try {
      useAppStore.getState().setAgentStatus(
        incomingKey,
        {
          state: 'working',
          prompt: 'working',
          agentType: 'claude'
        },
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
      return {
        replaceCalls,
        enumerations,
        entryReads,
        victimRemoved: !('tab-sleep-0:leaf-0' in after),
        incomingKept: incomingKey in after
      }
    } finally {
      replaceSpy.mockRestore()
    }
  }

  const atR = measureMaterializations(750)
  const at10R = measureMaterializations(7_500)

  expect(atR.replaceCalls).toBe(1)
  expect(at10R.replaceCalls).toBe(1)
  expect(atR.enumerations).toBe(1)
  expect(at10R.enumerations).toBe(1)
  expect(atR.entryReads).toBeLessThanOrEqual(760)
  expect(at10R.entryReads).toBeLessThanOrEqual(7_510)
  expect(atR.victimRemoved).toBe(true)
  expect(at10R.victimRemoved).toBe(true)
  expect(atR.incomingKept).toBe(true)
  expect(at10R.incomingKept).toBe(true)
})
