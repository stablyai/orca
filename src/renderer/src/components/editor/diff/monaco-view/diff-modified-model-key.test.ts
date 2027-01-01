import { expect, it } from 'vitest'
import { nextModifiedModelKey } from './diff-modified-model-key'

it('keeps the model over the tab’s own saves and swaps it for every outside text', () => {
  const opened = {
    modifiedContent: 'a\n',
    modifiedModelKey: nextModifiedModelKey(undefined, 'a\n')
  }

  const saved = {
    modifiedContent: 'a mine\n',
    modifiedModelKey: nextModifiedModelKey(opened, 'a mine\n', true)
  }
  expect(saved.modifiedModelKey).toBe(opened.modifiedModelKey)
  // The same text read back from disk.
  expect(nextModifiedModelKey(saved, 'a mine\n')).toBe(saved.modifiedModelKey)

  expect(nextModifiedModelKey(saved, 'a mine\nagent\n')).not.toBe(saved.modifiedModelKey)
  // An agent puts back the text from before the save: undo in the kept model would take that back.
  expect(nextModifiedModelKey(saved, 'a\n')).not.toBe(saved.modifiedModelKey)
})
