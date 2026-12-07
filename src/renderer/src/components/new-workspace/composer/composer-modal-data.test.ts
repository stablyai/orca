import { expect, it } from 'vitest'
import { hasComposerModalUnsavedDraft } from './composer-modal-data'

const cleanCardProps: Parameters<typeof hasComposerModalUnsavedDraft>[0] = {
  name: '',
  note: '',
  branchNameOverride: '',
  linkedWorkItem: null,
  smartNameSelection: null,
  setupDecision: null,
  defaultSetupDecision: null,
  sparseSelectedPresetId: null
}

it('reports false when composer fields and setup/sparse selections are untouched', () => {
  expect(hasComposerModalUnsavedDraft(cleanCardProps, {})).toBe(false)
})

it('reports false when setupDecision matches the repo defaultSetupDecision', () => {
  expect(
    hasComposerModalUnsavedDraft(
      { ...cleanCardProps, setupDecision: 'run', defaultSetupDecision: 'run' },
      {}
    )
  ).toBe(false)
  expect(
    hasComposerModalUnsavedDraft(
      { ...cleanCardProps, setupDecision: 'skip', defaultSetupDecision: 'skip' },
      {}
    )
  ).toBe(false)
})

it('reports true when Quick Create setup decision differs from defaultSetupDecision', () => {
  expect(
    hasComposerModalUnsavedDraft({ ...cleanCardProps, setupDecision: 'run' }, {})
  ).toBe(true)
  expect(
    hasComposerModalUnsavedDraft(
      { ...cleanCardProps, setupDecision: 'skip', defaultSetupDecision: 'run' },
      {}
    )
  ).toBe(true)
})

it('reports true when a Quick Create sparse checkout preset is selected', () => {
  expect(
    hasComposerModalUnsavedDraft({ ...cleanCardProps, sparseSelectedPresetId: 'preset-1' }, {})
  ).toBe(true)
})
