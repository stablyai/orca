import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('removes the list indentation from a code block nested in a list item', () => {
  expect(
    markdownToDocText('1. Add the helper:\n   ```py\n   def f():\n       return 1\n   ```').text
  ).toBe('Add the helper:\ndef f():\n    return 1')
})
