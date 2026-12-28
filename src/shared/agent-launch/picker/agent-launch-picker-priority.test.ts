import { describe, expect, it } from 'vitest'
import { agentPickerPaneRowsCanGroup } from './agent-launch-picker-priority'
import type { TuiAgent } from '../catalog/tui-agent'

const agentRow = (agent: TuiAgent) => ({ agent })
const resultRow = (agent: TuiAgent) => ({ entry: { agent } })

describe('agent picker pane row grouping', () => {
  it('retains the flat layout when grouping would move an explicitly named agent below the pane', () => {
    // Pi pane with an `opencode/big-pickle` model: the OpenCode agent row leads, then Pi's model.
    expect(agentPickerPaneRowsCanGroup([agentRow('opencode')], [resultRow('pi')], 'pi', true)).toBe(
      false
    )
  })

  it('groups active-tab rows first when no other agent is named', () => {
    expect(
      agentPickerPaneRowsCanGroup(
        [agentRow('antigravity'), agentRow('ante')],
        [resultRow('antigravity'), resultRow('ante')],
        'antigravity',
        false
      )
    ).toBe(true)
    expect(
      agentPickerPaneRowsCanGroup(
        [agentRow('opencode')],
        [resultRow('opencode'), resultRow('pi')],
        'opencode',
        false
      )
    ).toBe(true)
  })

  it('requires the combined rows to be pane-first when another agent is named', () => {
    expect(
      agentPickerPaneRowsCanGroup(
        [agentRow('pi')],
        [resultRow('pi'), resultRow('opencode')],
        'pi',
        true
      )
    ).toBe(true)
    expect(
      agentPickerPaneRowsCanGroup(
        [agentRow('opencode')],
        [resultRow('pi'), resultRow('opencode')],
        'pi',
        true
      )
    ).toBe(false)
  })
})
