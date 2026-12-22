import { expect, it } from 'vitest'
import { commandProgram, feedAskLine } from './feed-ask-line'

it('tells programs from the shell keywords that open a compound command', () => {
  const commands = [
    'for f in src/*.ts; do wc -l "$f"; done',
    'cd app && while true; do sleep 1; done',
    'if [ -f a ]; then cat a; fi',
    'cd app && FOO=1 pnpm test',
    'sudo pnpm i',
    '/usr/bin/git status'
  ]
  expect(commands.map(commandProgram)).toEqual([null, null, null, 'pnpm', 'pnpm', 'git'])
})

it('asks to run a command, not a shell keyword, for a loop', () => {
  const agent = {
    state: 'blocked',
    toolName: 'Bash',
    toolInput: 'for f in src/*.ts; do wc -l "$f"; done',
    lastAssistantMessage: null
  } as const
  expect(feedAskLine(agent, (key) => key)).toBe('home.feed.ask.runCommand')
})
