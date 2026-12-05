import { expect, it } from 'vitest'
import { agentPickerBodyHeight } from './AgentPickerAgentRail'

it('sizes a row-height body in whole rows and leaves the launch picker’s height as it was', () => {
  for (const agents of [1, 5, 9, 14]) {
    const px = Number.parseInt(agentPickerBodyHeight(agents, false, 72, 36), 10)
    expect(px % 36).toBe(0)
    expect(px).toBeGreaterThanOrEqual(272 + 72)
  }
  expect(agentPickerBodyHeight(5, true, 82)).toBe('calc(max(17rem, 197px) + 82px)')
})
