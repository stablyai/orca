import { expect, it } from 'vitest'
import { tokenizeStartupCommand } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { joinArgumentLines } from './arguments-line-breaks'

it('keeps the next launch flag separate after an escaped backslash', () => {
  const pasted = '--append-system-prompt Use\\ C:\\\\\n--model sonnet'

  expect(tokenizeStartupCommand(joinArgumentLines(pasted), 'posix')).toMatchObject({
    ok: true,
    tokens: ['--append-system-prompt', 'Use C:\\', '--model', 'sonnet']
  })
})
