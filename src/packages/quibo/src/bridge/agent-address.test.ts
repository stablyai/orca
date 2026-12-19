import { expect, it } from 'vitest'
import { isAgentAddress } from './agent-address'

it('accepts stable agent names and rejects malformed addresses', () => {
  const stable = ['architect', 'human', 'worker-et-9903', 'tester-et-9905', 'retro']
  const malformed = [
    '',
    ' architect',
    'architect ',
    'worker 1',
    '-worker',
    'worker-',
    'worker--1',
    '9903',
    '../architect',
    'architect,human',
    'architect\n',
    `worker-${'a'.repeat(64)}`
  ]
  expect(stable.filter((name) => !isAgentAddress(name))).toEqual([])
  expect(malformed.filter(isAgentAddress)).toEqual([])
})
