import { expect, it } from 'vitest'
import { tokenizeCustomCommandTemplate } from '#shared/source-control/ai/generation/commit-message-prompt'
import { joinArgumentLines } from './arguments-line-breaks'

it('drops a continuation marker on the first line of pasted arguments', () => {
  // Why: a marker at the very start was kept, so every launch got an extra ' ' argument.
  for (const marker of ['\\', '`', '^']) {
    const joined = joinArgumentLines(
      [marker, `  --verbose ${marker}`, '  --add-dir ../shared'].join('\n')
    )
    expect(joined.trim().split(/\s+/)).toEqual(['--verbose', '--add-dir', '../shared'])
  }
})

it.each(['\n', '\r\n'])(
  'keeps words apart after an escaped backslash in a double-quoted prompt (%j)',
  (eol) => {
    const pasted = ['--append-system-prompt "Use C:\\\\', 'and D:\\\\" --model sonnet'].join(eol)

    expect(tokenizeCustomCommandTemplate(joinArgumentLines(pasted))).toMatchObject({
      ok: true,
      tokens: ['--append-system-prompt', 'Use C:\\ and D:\\', '--model', 'sonnet']
    })
  }
)
