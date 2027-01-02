import { describe, expect, it } from 'vitest'
import { createStore, type StateCreator } from 'zustand/vanilla'
import {
  createPaneForegroundAgentSlice,
  type PaneForegroundAgentSlice
} from './pane-foreground-agent'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slice reads and writes only its own fields of AppState.
const slice = createPaneForegroundAgentSlice as unknown as StateCreator<PaneForegroundAgentSlice>

function foregroundStore() {
  return createStore<PaneForegroundAgentSlice>()(slice)
}

const PANE = 'tab:leaf'

describe('pane foreground suspension latch', () => {
  it('latches a suspended agent even when a code-less shell row comes before its 148', () => {
    const store = foregroundStore()
    const { setPaneForegroundAgent } = store.getState()
    setPaneForegroundAgent(PANE, { agent: 'claude', shellForeground: false })
    setPaneForegroundAgent(PANE, { agent: null, shellForeground: true })
    setPaneForegroundAgent(PANE, { agent: null, shellForeground: true, exitCode: 148 })
    // A later command's own code keeps the latch until the agent is back in the foreground.
    setPaneForegroundAgent(PANE, { agent: null, shellForeground: true, exitCode: 0 })
    expect(store.getState().paneForegroundAgentByPaneKey[PANE]?.suspendedAgent).toBe(true)
    setPaneForegroundAgent(PANE, { agent: 'claude', shellForeground: false })
    expect(store.getState().paneForegroundAgentByPaneKey[PANE]?.suspendedAgent).toBeUndefined()
  })

  it('latches a suspended agent when a command starts before the read after Ctrl+Z settles', () => {
    const store = foregroundStore()
    const { setPaneForegroundAgent } = store.getState()
    setPaneForegroundAgent(PANE, { agent: 'claude', shellForeground: false })
    setPaneForegroundAgent(PANE, { agent: null, shellForeground: false })
    setPaneForegroundAgent(PANE, { agent: null, shellForeground: true, exitCode: 148 })
    expect(store.getState().paneForegroundAgentByPaneKey[PANE]?.suspendedAgent).toBe(true)
  })
})
