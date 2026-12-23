import { describe, expect, it } from 'vitest'
import { closeAgentPickerWhenLaunched } from './close-agent-picker-when-launched'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper reads only the model confirmation fields supplied here.
const catalog = {
  origin: 'probe',
  models: [{ id: 'model-a', label: 'Model A', savesAgentDefault: true }]
} as never
const draft = { surface: 'chat', choices: { model: 'model-a' } }

describe('closeAgentPickerWhenLaunched', () => {
  it('keeps a picker open when a default-model confirmation is declined', async () => {
    let closed = false
    const answer = closeAgentPickerWhenLaunched(
      () => {
        closed = true
      },
      Promise.resolve('declined'),
      draft,
      catalog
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
      catalog
    )
    expect(closed).toBe(false)
    pending.resolve(true)
    await expect(answer).resolves.toBe(true)
    expect(closed).toBe(true)
  })

  it('closes immediately for a prompt launch that asks no model question', () => {
    let closed = false
    closeAgentPickerWhenLaunched(
      () => {
        closed = true
      },
      Promise.resolve(true),
      { surface: 'chat', choices: { model: 'other-model' } },
      catalog
    )
    expect(closed).toBe(true)
  })
})
