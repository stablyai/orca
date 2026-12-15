import { expect, it } from 'vitest'
import { withLaunchEffortDefault } from './agent-launch-setup-default-effort'
import { TEXT_ACTION_DEFAULT_MODEL } from '../../../../shared/agent-launch/picker/agent-launch-picker-text-action'
import type { Translate } from '@/i18n/use-translate'
import type { SessionOptionDescriptor } from '../../../../shared/native-chat/input/native-chat-session-options'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentDedicatedChoices } from '../../../../shared/agent-launch/choices/agent-launch-choices'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fallback text is read.
const t = ((_key: string, fallback: string) => fallback) as Translate

const EFFORT: SessionOptionDescriptor = {
  id: 'effort',
  label: 'Effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: ['low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({ value, label: value }))
  },
  valueSource: 'unknown',
  transport: 'agent-session',
  settable: true
}

function entry(structured: AgentDedicatedChoices): AgentPickerEntry {
  return {
    agent: 'claude',
    label: 'Claude',
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: { options: {} },
    structured,
    catalog: { origin: 'unknown' }
  }
}

const draft = (choices: AgentDedicatedChoices): AgentPickerDraft => ({
  agent: 'claude',
  surface: 'chat',
  choices
})

const offersDefault = (structured: AgentDedicatedChoices, choices: AgentDedicatedChoices) => {
  const [row] = withLaunchEffortDefault([EFFORT], entry(structured), draft(choices), t)
  return row.kind.type === 'select' && row.kind.choices[0]?.value === TEXT_ACTION_DEFAULT_MODEL
}

it('offers Default when a picked model drops the Settings effort', () => {
  // The launch sends no effort here, so the slider must not fall back to no level at all.
  expect(offersDefault({ options: { effort: 'high' } }, { model: 'sonnet', options: {} })).toBe(
    true
  )
  expect(
    offersDefault({ model: 'opus', options: { effort: 'xhigh' } }, { model: 'sonnet', options: {} })
  ).toBe(true)
})

it('leaves Default out while the Settings effort still applies to the launch', () => {
  expect(offersDefault({ options: { effort: 'high' } }, { options: {} })).toBe(false)
  expect(
    offersDefault({ model: 'opus', options: { effort: 'xhigh' } }, { model: 'opus', options: {} })
  ).toBe(false)
})

it('keeps Default while the draft picks its own level', () => {
  expect(offersDefault({ options: {} }, { model: 'sonnet', options: { effort: 'low' } })).toBe(true)
  // The draft's own level never hides Default, so the stops stay put as levels are picked.
  expect(
    offersDefault({ options: { effort: 'high' } }, { model: 'sonnet', options: { effort: 'low' } })
  ).toBe(true)
})

it('offers Default in a terminal launch whose picked model drops the Settings effort', () => {
  const terminal = (choices: AgentDedicatedChoices) => {
    const [row] = withLaunchEffortDefault(
      [EFFORT],
      {
        ...entry({ options: {} }),
        surfaces: ['terminal'],
        defaultSurface: 'terminal',
        terminal: { model: 'opus', options: { effort: 'xhigh' } }
      },
      { agent: 'claude', surface: 'terminal', choices },
      t
    )
    return row.kind.type === 'select' && row.kind.choices[0]?.value === TEXT_ACTION_DEFAULT_MODEL
  }
  expect(terminal({ model: 'sonnet', options: {} })).toBe(true)
  expect(terminal({ model: 'opus', options: {} })).toBe(false)
})

it('selects Default once the draft delegates effort over a Settings level', () => {
  const [row] = withLaunchEffortDefault(
    [EFFORT],
    entry({ options: { effort: 'high' } }),
    { ...draft({ options: {} }), delegated: ['effort'] },
    t
  )
  expect(row.kind.type === 'select' && row.kind.currentValue).toBe(TEXT_ACTION_DEFAULT_MODEL)
})
