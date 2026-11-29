import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { estimateStateCollectionKB } from '@/diagnostics/memory/state-collection-byte-estimate'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { AgentStatusProjectionState } from './agent-status-projection-state'
import { captureAgentStatusProjectionInputs } from './agent-status-projection-inputs'
import { captureAgentStatusView } from '../status-ownership/agent-status-transaction-owner'
import { acceptTerminalParkingInputs } from '@/store/terminals/parking/terminal-parking-input-owner'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'

describe('agent-status projection & parking narrow-input retention contract', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('stores only narrow projection inputs in a non-enumerable slot and never retains full AppState', () => {
    const data = new AgentStatusProjectionState()
    const state = useAppStore.getState()
    const captured = captureAgentStatusProjectionInputs(state)
    data.inputs = captured

    expect(Object.keys(data)).not.toContain('inputs')
    expect(Object.hasOwn(data, 'inputs')).toBe(false)
    expect(data.inputs).toBe(captured)
    expect(Object.keys(captured)).toHaveLength(22)
    expect('agentStatusByPaneKey' in captured).toBe(false)
    expect('activeModal' in captured).toBe(false)
  })

  it('keeps noop prepare() side-effect-free on aborted writes and preserves diffing on later mutations', () => {
    const worktreeId = 'wt-retention-test'
    const tabId = 'tab-retention-1'
    const leafId = '11111111-1111-4111-8111-111111111111'
    useAppStore.setState({
      tabsByWorktree: {
        [worktreeId]: [makeTab({ id: tabId, worktreeId, title: '✳ Claude Code' })]
      },
      ptyIdsByTabId: {
        [tabId]: ['pty-retention-1']
      },
      terminalLayoutsByTabId: {
        [tabId]: {
          root: { type: 'leaf', leafId },
          activeLeafId: leafId,
          expandedLeafId: null
        }
      }
    })
    const initialRows = useAppStore.getState().agentStatusByPaneKey.projection.list(worktreeId)
    expect(initialRows).toHaveLength(1)

    // Unrelated write should hit the noop path; calling prepare() without committing must not leak
    // or break a subsequent real mutation.
    const stateBefore = useAppStore.getState()
    const noopCommit = stateBefore.agentStatusByPaneKey.projection.prepare(stateBefore, [])
    expect(typeof noopCommit).toBe('function')

    // Deliberately skip calling noopCommit, then perform a real topology mutation.
    useAppStore.setState({ tabsByWorktree: {} })
    expect(useAppStore.getState().agentStatusByPaneKey.projection.list(worktreeId)).toHaveLength(0)
  })

  it('does not attribute sibling slices to agentStatusByPaneKey in live or captured store views', () => {
    const heavyPayload = 'y'.repeat(20_000)
    const heavyTabs = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [
        `wt-${i}`,
        [makeTab({ id: `tab-${i}`, worktreeId: `wt-${i}`, title: heavyPayload })]
      ])
    )
    useAppStore.setState({
      tabsByWorktree: heavyTabs,
      modalData: { heavy: heavyPayload.repeat(4) }
    })

    const liveReport = estimateStateCollectionKB(useAppStore.getState(), 16)
    expect(liveReport.tabsByWorktree).toBeGreaterThanOrEqual(300)
    expect(liveReport.agentStatusByPaneKey ?? 0).toBeLessThan(20)

    const capturedState = captureAgentStatusView(useAppStore.getState())
    const capturedReport = estimateStateCollectionKB(capturedState, 16)
    expect(capturedReport.tabsByWorktree).toBeGreaterThanOrEqual(300)
    expect(capturedReport.agentStatusByPaneKey ?? 0).toBeLessThan(20)
  })

  it('skips parking input diffs on unrelated store writes while still detecting parking mutations', () => {
    const statuses = readRuntimeStatuses()
    const baseState = useAppStore.getState()
    acceptTerminalParkingInputs(baseState, statuses)

    // Unrelated store snapshot produces a brand new AppState root with identical parking inputs.
    const unrelatedState = { ...baseState, modalData: { probe: true } }
    const afterUnrelated = acceptTerminalParkingInputs(unrelatedState, statuses)
    expect(afterUnrelated.size).toBe(0)

    // Real parking input mutation is still detected accurately.
    const worktreeId = 'wt-parking-1'
    const updatedState = {
      ...unrelatedState,
      tabsByWorktree: {
        [worktreeId]: [makeTab({ id: 'tab-park-1', worktreeId })]
      }
    }
    const afterParkingChange = acceptTerminalParkingInputs(updatedState, statuses)
    expect(afterParkingChange.has(worktreeId)).toBe(true)
  })
})
