import { expect, it } from 'vitest'
import { pickSourceControlLaunchAgent } from '../../source-control/ai/source-control-launch-agent-selection'
import { pickTuiAgent } from './tui-agent-selection'

it('requires a choice before sending work to an approval-free Unharnessed kernel', () => {
  const detected = ['unharnessed'] as const
  expect(pickTuiAgent(null, detected)).toBeNull()
  expect(pickTuiAgent('codex', detected)).toBeNull()
  expect(pickTuiAgent('unharnessed', detected)).toBe('unharnessed')
  expect(
    pickSourceControlLaunchAgent({ defaultAgent: null, detectedAgents: [...detected] })
  ).toBeNull()
})
