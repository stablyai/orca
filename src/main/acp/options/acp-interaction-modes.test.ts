import { expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { OPENCODE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { COPILOT_ACP_DIALECT } from '../acp-dialects/copilot-dialect'
import { acpInteractionModeValue, acpInteractionModes } from './acp-interaction-modes'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>

function modeSelect(currentValue: string, modes: [string, string][]): SelectOption {
  return {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue,
    options: modes.map(([value, name]) => ({ value, name }))
  }
}

// DevEco Code runs through the OpenCode dialect and lists Build, Plan and Goal.
const DEVECO_MODES: [string, string][] = [
  ['build', 'Build'],
  ['plan', 'Plan'],
  ['goal', 'Goal']
]

it('offers every listed OpenCode mode and maps each back to the id the agent listed', () => {
  const select = modeSelect('goal', DEVECO_MODES)
  const modes = acpInteractionModes(OPENCODE_ACP_DIALECT, select)
  expect(modes).toEqual({
    choices: [
      { value: 'default', label: 'Build' },
      { value: 'plan', label: 'Plan' },
      { value: 'goal', label: 'Goal' }
    ],
    current: 'goal'
  })
  expect(
    modes?.choices.map((choice) =>
      acpInteractionModeValue(OPENCODE_ACP_DIALECT, select, choice.value)
    )
  ).toEqual(['build', 'plan', 'goal'])
  // A mode the agent no longer lists is never written.
  expect(acpInteractionModeValue(OPENCODE_ACP_DIALECT, select, 'review')).toBeNull()
})

it('drops an unmapped mode spelled like Build or Plan, empty or too long, so every pick runs', () => {
  const select = modeSelect('default', [
    ...DEVECO_MODES,
    ['default', 'Default'],
    ['', 'Empty'],
    ['x'.repeat(257), 'Long']
  ])
  expect(acpInteractionModes(OPENCODE_ACP_DIALECT, select)).toEqual({
    choices: [
      { value: 'default', label: 'Build' },
      { value: 'plan', label: 'Plan' },
      { value: 'goal', label: 'Goal' }
    ],
    current: undefined
  })
})

it('keeps Build and Plan only for a dialect that does not list its own modes', () => {
  const agent = 'https://agentclientprotocol.com/protocol/session-modes#agent'
  const plan = 'https://agentclientprotocol.com/protocol/session-modes#plan'
  const autopilot = 'https://agentclientprotocol.com/protocol/session-modes#autopilot'
  const select = modeSelect(agent, [
    [agent, 'Agent'],
    [plan, 'Plan'],
    [autopilot, 'Autopilot']
  ])
  expect(acpInteractionModes(COPILOT_ACP_DIALECT, select)).toBeNull()
  expect(acpInteractionModeValue(COPILOT_ACP_DIALECT, select, 'plan')).toBe(plan)
  expect(acpInteractionModeValue(COPILOT_ACP_DIALECT, select, autopilot)).toBeNull()
})

it('keeps the modes an agent lists when it has no Build, with the one it runs', () => {
  const select = modeSelect('goal', [
    ['plan', 'Plan'],
    ['goal', 'Goal']
  ])
  expect(acpInteractionModes(OPENCODE_ACP_DIALECT, select)).toEqual({
    choices: [
      { value: 'plan', label: 'Plan' },
      { value: 'goal', label: 'Goal' }
    ],
    current: 'goal'
  })
  expect(acpInteractionModes(OPENCODE_ACP_DIALECT, modeSelect('', [['', 'Empty']]))).toBeNull()
})
