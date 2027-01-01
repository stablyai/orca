import { describe, expect, it } from 'vitest'
import { closeAgentPickerWhenLaunched } from './close-agent-picker-when-launched'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'

const entry: AgentPickerEntry = {
  agent: 'gajae-code',
  label: 'Gajae Code',
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the model consent fields are read.
  catalog: {
    origin: 'probe',
    models: [{ id: 'model-a', label: 'Model A', savesAgentDefault: true }]
  } as never
}
const draft: AgentPickerDraft = {
  agent: 'gajae-code',
  surface: 'chat',
  choices: { model: 'model-a' }
}

describe('closeAgentPickerWhenLaunched', () => {
  it('keeps a picker open when a default-model confirmation is declined', async () => {
    let closed = false
    const answer = closeAgentPickerWhenLaunched(
      () => {
        closed = true
      },
      Promise.resolve('declined'),
      draft,
      entry
    )
    await expect(answer).resolves.toBe('declined')
    expect(closed).toBe(false)
  })

  it('keeps a pending default-model confirmation from closing the picker early', async () => {
    let closed = false
    const pending = Promise.withResolvers<boolean>()
    const answer = closeAgentPickerWhenLaunched(
      () => {
        closed = true
      },
      pending.promise,
      draft,
      entry
    )
    expect(closed).toBe(false)
    pending.resolve(true)
    await expect(answer).resolves.toBe(true)
    expect(closed).toBe(true)
  })

  it('keeps a default-saving argument model in the picker through a declined launch', async () => {
    let closed = false
    const argumentDraft: AgentPickerDraft = {
      agent: 'gajae-code',
      surface: 'chat',
      choices: {},
      arguments: '--model model-a'
    }
    const result = closeAgentPickerWhenLaunched(
      () => {
        closed = true
      },
      Promise.resolve('declined'),
      argumentDraft,
      entry
    )
    await expect(result).resolves.toBe('declined')
    expect(closed).toBe(false)
  })

  it('closes immediately for a prompt launch that asks no model question', () => {
    let closed = false
    closeAgentPickerWhenLaunched(
      () => {
        closed = true
      },
      Promise.resolve(true),
      { ...draft, choices: { model: 'gajae-code/other-preset' } },
      entry
    )
    expect(closed).toBe(true)
  })
})
