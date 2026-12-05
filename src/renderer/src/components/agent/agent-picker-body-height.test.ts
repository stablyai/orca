import { expect, it } from 'vitest'
import { agentPickerBodyHeight, agentPickerWholeRowListHeight } from './AgentPickerAgentRail'

it('ends a row-height list on a whole row above the rail, and leaves the launch picker as it was', () => {
  for (const agents of [1, 5, 9, 14]) {
    const px = agentPickerWholeRowListHeight(agents, false, 32)
    // 4px of group padding, then whole rows.
    expect((px - 4) % 32).toBe(0)
    expect(px).toBeGreaterThanOrEqual(agents * 30 + 8)
  }
  expect(agentPickerBodyHeight(5, true, 82)).toBe('calc(max(17rem, 197px) + 82px)')
})
