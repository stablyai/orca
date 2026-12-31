import { expect, it } from 'vitest'
import { claudeSubmitInput } from './claude-submit-keybinding'

const chat = (bindings: Record<string, string | null>, context = 'Chat'): string =>
  JSON.stringify({ bindings: [{ context, bindings }] })

// Wrong bytes leave every prompt unsent; these were each accepted or refused by Claude 2.1.358.
it.each([
  ['ctrl+enter', '\x1b[13;5u'],
  ['alt+enter', '\x1b[13;3u'],
  ['cmd+enter', '\x1b[13;9u'],
  ['ctrl+s', '\x1b[115;5u']
])('submits with %s once Enter is rebound', (chord, bytes) => {
  expect(claudeSubmitInput(chat({ enter: 'chat:newline', [chord]: 'chat:submit' }))).toBe(bytes)
})

it.each([
  ['nothing is bound', '{}'],
  ['Enter still submits', chat({ 'ctrl+enter': 'chat:submit' })],
  ['another context rebinds it', chat({ enter: 'chat:newline' }, 'Settings')],
  ['no chord submits', chat({ enter: 'chat:newline' })],
  ['the only chord has two keys', chat({ enter: 'chat:newline', 'ctrl+x ctrl+s': 'chat:submit' })],
  ['the only key would be typed', chat({ enter: 'chat:newline', s: 'chat:submit' })],
  [
    'Claude ignores the file',
    `// note\n${chat({ enter: 'chat:newline', 'ctrl+enter': 'chat:submit' })}`
  ]
])('keeps Enter when %s', (_case, text) => {
  expect(claudeSubmitInput(text)).toBe('\r')
})
