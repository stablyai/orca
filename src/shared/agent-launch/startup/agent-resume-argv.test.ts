import { expect, it } from 'vitest'
import { getAgentSessionNameArgv } from './agent-resume-argv'

it('keeps a session name one argv value on one line', () => {
  expect(getAgentSessionNameArgv('claude', ' alpha\r\nbeta\tgamma ')).toEqual([
    '--name',
    'alpha beta gamma'
  ])
})
