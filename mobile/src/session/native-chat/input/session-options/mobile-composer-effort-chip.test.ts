import { describe, expect, it } from 'vitest'
import type { SessionOptionDescriptor } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import { sayNativeChatSessionOptionEnglish as say } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-labels'
import { composerEffortChipText, composerEffortDescriptor } from './mobile-composer-effort-chip'

const model: SessionOptionDescriptor = {
  id: 'model',
  label: 'Model',
  category: 'model',
  kind: { type: 'select', currentValue: 'opus', choices: [{ value: 'opus', label: 'Opus' }] },
  valueSource: 'applied',
  transport: 'agent-session',
  settable: true
}

function effort(overrides: Partial<SessionOptionDescriptor> = {}): SessionOptionDescriptor {
  return {
    id: 'effort',
    label: 'Effort',
    category: 'thought_level',
    kind: {
      type: 'select',
      currentValue: 'xhigh',
      choices: [
        { value: 'low', label: 'low' },
        { value: 'medium', label: 'medium' },
        { value: 'xhigh', label: 'xhigh' }
      ]
    },
    valueSource: 'applied',
    transport: 'agent-session',
    settable: true,
    ...overrides
  }
}

describe('composerEffortDescriptor', () => {
  it('offers the chip only when the model has more than one effort level to pick', () => {
    const running = effort()
    expect(composerEffortDescriptor([model, running])).toBe(running)
    expect(composerEffortDescriptor([model])).toBeNull()
    expect(composerEffortDescriptor([model, effort({ settable: false })])).toBeNull()
    expect(
      composerEffortDescriptor([model, effort({ action: { type: 'toggle-command' } })])
    ).toBeNull()
    expect(
      composerEffortDescriptor([
        model,
        effort({
          kind: {
            type: 'select',
            currentValue: 'high',
            choices: [
              { value: 'high', label: 'high' },
              { value: 'max', label: 'max', hidden: true }
            ]
          }
        })
      ])
    ).toBeNull()
  })
})

describe('composerEffortChipText', () => {
  it('shows the short level, and never claims a level the agent has not reported', () => {
    expect(composerEffortChipText(effort(), say)).toBe('XHigh')
    expect(composerEffortChipText(effort({ valueSource: 'unknown' }), say)).toBe('Effort')
  })
})
