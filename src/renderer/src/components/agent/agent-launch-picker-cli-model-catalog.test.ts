import { expect, it } from 'vitest'
import { agentPickerListsCliModels } from './agent-launch-picker-cli-model-catalog'

it('reads Claude Agent Teams models from the host catalog Claude shares, not a CLI listing', () => {
  expect(agentPickerListsCliModels({ agent: 'claude' })).toBe(false)
  expect(agentPickerListsCliModels({ agent: 'claude-agent-teams' })).toBe(false)
})
