import { describe, expect, it } from 'vitest'
import { agentRowTerminalPaneKey } from './agent-row-pane-key'

describe('agentRowTerminalPaneKey', () => {
  it('names a live row’s own pane', () => {
    expect(agentRowTerminalPaneKey({ paneKey: 'tab-1:leaf-1', rowSource: 'live' })).toBe(
      'tab-1:leaf-1'
    )
    expect(agentRowTerminalPaneKey({ paneKey: 'tab-1:leaf-1' })).toBe('tab-1:leaf-1')
  })

  it('names the parent pane for a subagent row, which has none of its own', () => {
    expect(
      agentRowTerminalPaneKey({
        paneKey: 'subagent:tab-1:leaf-1:a1',
        rowSource: 'subagent',
        activationPaneKey: 'tab-1:leaf-1'
      })
    ).toBe('tab-1:leaf-1')
    expect(
      agentRowTerminalPaneKey({ paneKey: 'subagent:tab-1:leaf-1:a1', rowSource: 'subagent' })
    ).toBeUndefined()
  })
})
