import { expect, it } from 'vitest'
import { countMatchingMcpProcesses } from './mcp-process-counts'

it('attributes direct command matches only to an unambiguous, unchanged delivery', () => {
  const a = { name: 'docs', command: 'node', args: ['docs.js'], digest: 'a' }
  const b = { ...a, name: 'internal', digest: 'b' }
  const agents = new Map([
    [10, new Map([['docs', 'a']])],
    [
      20,
      new Map([
        ['docs', 'a'],
        ['internal', 'b']
      ])
    ],
    [30, new Map([['docs', 'previous']])],
    [40, new Map([['internal', 'b']])]
  ])
  const row = (pid: number, ppid: number) => ({ pid, ppid, command: '/usr/bin/node docs.js' })
  const rows = [
    row(11, 10),
    row(12, 10),
    row(12, 10),
    row(13, 11),
    row(21, 20),
    row(31, 30),
    row(41, 40),
    row(99, 98),
    { ...row(14, 10), stat: 'Z' },
    { ...row(15, 10), command: 'node docs.js --other' }
  ]
  expect([...countMatchingMcpProcesses(rows, agents, [a, b], false)]).toEqual([
    ['docs', 2],
    ['internal', 1]
  ])
  expect([
    ...countMatchingMcpProcesses(
      [{ pid: 11, ppid: 10, command: '"C:\\Program Files\\Node\\node.exe" docs.js' }],
      agents,
      [a, b],
      true
    )
  ]).toEqual([['docs', 1]])
})
