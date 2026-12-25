import { expect, it } from 'vitest'
import { AcpSubagents } from './acp-subagents'

it('deduplicates bounded early and live previews within one child run only', () => {
  const children = new AcpSubagents()
  const call = (suffix: string) =>
    children.toolCalled(
      'child',
      'call',
      { name: 'Bash', input: { command: 'x'.repeat(4096) + suffix } },
      1
    )
  const start = () => children.translate([{ id: 'child', restart: true }], {}, 2)
  call('early')
  start()
  call('live')
  expect(children.drainEvidence()).toMatchObject([
    { type: 'live' },
    { type: 'operation', operation: { input: 'x'.repeat(160) } }
  ])
  children.acknowledgeStop('child')
  call('late')
  expect(children.drainEvidence()).toEqual([])
  start()
  call('live')
  expect(children.drainEvidence().map((edge) => edge.type)).toEqual(['live', 'operation'])
})
