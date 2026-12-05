import { describe, expect, it } from 'vitest'
import { createdTerminalLeafId, createdTerminalTabId } from './web-runtime-terminal-identity'

const LEAF = '0b6f6c1e-3d2a-4c55-9a7e-2f1d8c4b5a69'

describe('created agent terminal identity', () => {
  it('reads the tab the host named', () => {
    expect(createdTerminalTabId({ tabId: 'tab-1', paneKey: `tab-1:${LEAF}` })).toBe('tab-1')
  })

  it('reads the tab from the pane when a replayed create names only the pane', () => {
    const terminal = { paneKey: `tab-1:${LEAF}` }
    expect(createdTerminalTabId(terminal)).toBe('tab-1')
    expect(createdTerminalLeafId(terminal)).toBe(LEAF)
  })

  it('names no tab when the host named neither', () => {
    expect(createdTerminalTabId({ paneKey: null })).toBeUndefined()
    expect(createdTerminalLeafId({ paneKey: null })).toBeUndefined()
  })
})
