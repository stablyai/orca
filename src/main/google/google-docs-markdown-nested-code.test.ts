import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('removes the list indentation from a code block nested in a list item', () => {
  expect(
    markdownToDocText('1. Add the helper:\n   ```py\n   def f():\n       return 1\n   ```').text
  ).toBe('Add the helper:\ndef f():\n    return 1')
})

it('removes tab list indentation from a nested code block', () => {
  expect(
    markdownToDocText('1. Add the helper:\n\t```py\n\tdef f():\n\t    return 1\n\t```').text
  ).toBe('Add the helper:\ndef f():\n    return 1')
})

it('measures list indentation in columns when tabs and spaces mix', () => {
  expect(
    markdownToDocText('1. Add the helper:\n\t```py\n    def f():\n\t    return 1\n    ```').text
  ).toBe('Add the helper:\ndef f():\n    return 1')
  expect(markdownToDocText('- Run:\n  ```make\n\tgo build\n  ```').text).toBe('Run:\n  go build')
})
