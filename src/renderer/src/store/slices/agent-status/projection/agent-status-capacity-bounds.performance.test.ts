import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import {
  decodeAgentSubagentsField,
  normalizeAgentSubagentsField
} from '../../../../../../shared/agent-status/contracts/agent-status-subagent-snapshot'
import { projectAgentChildWorkLegacySubagents } from '../../../../../../shared/agent-status/child-work/agent-status-child-work-projection'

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
  const decN = decodeAgentSubagentsField(makeWireSubagents(100))
  const dec10N = decodeAgentSubagentsField(makeWireSubagents(1_000))
  const projN = projectAgentChildWorkLegacySubagents(makeCandidates(100))
  const proj10N = projectAgentChildWorkLegacySubagents(makeCandidates(1_000))

  expect(normN?.length).toBe(64)
  expect(norm10N?.length).toBe(64)
  expect(decN?.length).toBe(64)
  expect(dec10N?.length).toBe(64)
  expect(projN?.length).toBe(64)
  expect(proj10N?.length).toBe(64)
})
