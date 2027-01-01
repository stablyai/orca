// Catches a reply shown as an empty row (read too early) or held back after it has words (too late).
import { expect, it } from 'vitest'
import { nativeChatFirstDrawnEnd, nativeChatReplyUndrawn } from './native-chat-first-drawn'

it.each([
  '',
  ' \n',
  '**',
  '> - ',
  '# ',
  '![',
  '`',
  '``',
  '```',
  '```ts',
  '```ts\n',
  '~~~\n  ',
  '> ```\n',
  '**\\',
  '\\\n'
])('finds nothing drawn in %j', (text) => {
  expect(nativeChatFirstDrawnEnd(text)).toBe(0)
})

it.each([
  ['OK', 'OK'],
  ['Hello there', 'Hello'],
  ['**Done.** Next', '**Done.**'],
  ['> - `a b`', '> - `a'],
  ['1. First', '1.'],
  ['\\*', '\\*'],
  ['\\# Not a title', '\\#'],
  ['> **\\!important', '> **\\!important'],
  ['```ts\nconst a = 1', '```ts\nconst'],
  ['```ts\n\n  }', '```ts\n\n  }'],
  ['```md\n# Title', '```md\n#'],
  ['```a b``` c', '```a'],
  ['漢字', '漢'],
  ['👍 yes', '👍']
])('shows the first word of %j', (text, shown) => {
  expect(text.slice(0, nativeChatFirstDrawnEnd(text))).toBe(shown)
})

it.each(['!!!', '    ***', '\t***', '\n    ```'])(
  'draws literal punctuation in %j immediately',
  (text) => {
    const undrawn = nativeChatReplyUndrawn({
      id: 'reply',
      role: 'assistant',
      source: 'transcript',
      timestamp: null,
      journalRevision: 1,
      state: 'running',
      blocks: [{ type: 'text', text }]
    })
    expect([undrawn, nativeChatFirstDrawnEnd(text)]).toEqual([false, text.length])
  }
)
