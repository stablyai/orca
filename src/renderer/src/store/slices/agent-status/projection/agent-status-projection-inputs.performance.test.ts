// #52153: agent-status projection pinned replaced AppState roots; keep inputs narrow and non-enumerable.
import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { estimateStateCollectionKB } from '@/diagnostics/memory/state-collection-byte-estimate'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { AgentStatusProjectionState } from './agent-status-projection-state'
import { captureAgentStatusProjectionInputs } from './agent-status-projection-inputs'
import { captureAgentStatusView } from '../status-ownership/agent-status-transaction-owner'

describe('agent-status projection narrow-input retention contract', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('keeps projection inputs in a non-enumerable slot', () => {
    const data = new AgentStatusProjectionState()
    data.inputs = captureAgentStatusProjectionInputs(useAppStore.getState())

    expect(Object.keys(data)).not.toContain('inputs')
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
})
