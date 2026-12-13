import { expect, it } from 'vitest'
import { hasComposerModalUnsavedDraft } from './composer-modal-data'

const clean: Parameters<typeof hasComposerModalUnsavedDraft>[0] = {
  name: '',
  note: '',
  smartNameSelection: null
}

it('counts a setup choice only when it differs from the repo default, and any sparse preset', () => {
  const dirty = (props: Partial<typeof clean>): boolean =>
    hasComposerModalUnsavedDraft({ ...clean, ...props }, {})
  expect(dirty({})).toBe(false)
  expect(dirty({ setupDecision: 'run', defaultSetupDecision: 'run' })).toBe(false)
  expect(dirty({ setupDecision: 'skip', defaultSetupDecision: 'run' })).toBe(true)
  expect(dirty({ setupDecision: 'run' })).toBe(true)
  expect(dirty({ sparseSelectedPresetId: 'preset-1' })).toBe(true)
})
