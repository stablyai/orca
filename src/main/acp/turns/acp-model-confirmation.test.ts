import { expect, it } from 'vitest'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { OPENCODE_REACTIVE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import {
  acpTurnModelGuard,
  assertAcpConfirmedOpenCodeMode,
  openCodeModeToConfirm
} from './acp-model-confirmation'

function session(currentMode: string): Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'> {
  const options = new AcpStructuredOptions(OPENCODE_REACTIVE_ACP_DIALECT)
  options.adoptConfigOptions([
    {
      type: 'select',
      id: 'mode',
      name: 'Agent',
      category: 'mode',
      currentValue: currentMode,
      options: ['build', 'plan', 'reviewer'].map((value) => ({ value, name: value }))
    }
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these assertions narrow the fake to the spec/options fields under test.
  return {
    spec: { dialect: OPENCODE_REACTIVE_ACP_DIALECT },
    options,
    turns: undefined
  } as unknown as Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>
}

it('requires a selected custom OpenCode agent to remain active through dispatch', () => {
  const selected = 'opencode:reviewer'
  expect(() => assertAcpConfirmedOpenCodeMode(session('reviewer'), selected)).not.toThrow()
  expect(() => assertAcpConfirmedOpenCodeMode(session('build'), selected)).toThrow(
    'selected OpenCode agent could not be confirmed'
  )
  const guard = acpTurnModelGuard(session('build'), { confirmedInteractionMode: selected })
  expect(guard.rejectBeforeStart).toBeDefined()
  expect(guard.rejectBeforeStart?.()).toMatchObject({ kind: 'providerRejected' })
})

it.each(['default', 'plan'])(
  'rechecks an already active %s before releasing a delayed prompt',
  (mode) => {
    const live = session(mode === 'default' ? 'build' : 'plan')
    expect(live.options.needsInteractionMode(mode)).toBe(false)
    const expected = openCodeModeToConfirm(live, mode)
    const guard = acpTurnModelGuard(live, { confirmedInteractionMode: expected })
    expect(guard.rejectBeforeStart?.()).toBeNull()
    live.options.adoptCurrentMode('reviewer')
    expect(guard.rejectBeforeStart?.()).toMatchObject({ kind: 'providerRejected' })
    expect(() => assertAcpConfirmedOpenCodeMode(live, expected)).toThrow(
      'selected OpenCode agent could not be confirmed'
    )
  }
)

it('requires a fresh mode report after an unfinished or unacknowledged agent change', () => {
  const live = session('reviewer')
  const expected = 'opencode:reviewer'
  const guard = acpTurnModelGuard(live, { confirmedInteractionMode: expected })
  live.options.invalidateInput('interactionMode')
  live.options.writing++
  live.options.adoptCurrentMode('reviewer')
  expect(guard.rejectBeforeStart?.()).toMatchObject({ kind: 'providerRejected' })
  live.options.writing--
  live.options.adoptOwnWrite('interactionMode', 'plan')
  expect(guard.rejectBeforeStart?.()).toMatchObject({ kind: 'providerRejected' })
  expect(() => assertAcpConfirmedOpenCodeMode(live, expected)).toThrow('could not be confirmed')
  live.options.adoptCurrentMode('reviewer')
  expect(guard.rejectBeforeStart?.()).toBeNull()
})

it('omits invalid active OpenCode agent IDs while preserving label and valid choices', () => {
  const longId = 'a'.repeat(600)
  const label = `  ${'Long Agent '.repeat(14)}  `
  const options = new AcpStructuredOptions(OPENCODE_REACTIVE_ACP_DIALECT)
  for (const currentValue of ['', longId]) {
    options.adoptConfigOptions([
      {
        type: 'select',
        id: 'mode',
        name: 'Agent',
        category: 'mode',
        currentValue,
        options: [
          { value: currentValue, name: label },
          { value: 'build', name: 'Build' },
          { value: 'plan', name: 'Plan' }
        ]
      }
    ])
    const menu = options.read().current.openCodeAgents
    expect(menu).toEqual({
      currentLabel: label.trim().slice(0, 128),
      choices: [
        { value: 'default', label: 'Build' },
        { value: 'plan', label: 'Plan' }
      ]
    })
    expect(menu?.currentValue).toBeUndefined()
  }
})
