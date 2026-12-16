import { expect, it } from 'vitest'
import {
  filterSetupScriptPromptDismissalsToValidRepos,
  getRecipeSetupScriptPromptDismissalKey,
  isSetupScriptPromptDismissed
} from './setup-script-prompt'

it('keeps a recipe dismissal across VM replacement only while its local source is registered', () => {
  const saved = [
    'generation-v1:runtime:old\0old-checkout',
    getRecipeSetupScriptPromptDismissalKey('source')
  ]
  const retained = filterSetupScriptPromptDismissalsToValidRepos(
    saved,
    new Set(['local\0source', 'ssh:next\0new-checkout'])
  )
  expect(retained).toEqual(['generation-v1:recipe\0source'])
  expect(isSetupScriptPromptDismissed('ssh:next\0new-checkout', retained, 'source')).toBe(true)
  expect(isSetupScriptPromptDismissed('local\0source', retained)).toBe(false)
  expect(
    filterSetupScriptPromptDismissalsToValidRepos(retained, new Set(['ssh:twin\0source']))
  ).toEqual([])
})
