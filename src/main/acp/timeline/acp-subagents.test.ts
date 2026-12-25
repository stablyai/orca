import { expect, it } from 'vitest'
import { AcpSubagents } from './acp-subagents'

it('bounds early and live previews and retires only the ended run’s call cache', () => {
  const children = new AcpSubagents()
  const call = (id: string) =>
    children.toolCalled(id, 'call', { name: 'Bash', input: { command: 'x'.repeat(4096) } }, 1)
  call('first')
  // Evidence alone cannot reveal what a live parent still retains.
  expect(children['earlyCalls'].get('first')?.input).toBe('x'.repeat(160))
  children.translate([{ id: 'first' }, { id: 'second' }], {}, 2)
  call('second')
  children.drainEvidence()
  const known = children['known']
  expect(known.get('first')?.calls?.get('call')).toBe('x'.repeat(160))
  children.reconcile('first', 'completed', 'parent', 3)
  expect(known.get('first')).toMatchObject({ ended: 'completed' })
  expect(known.get('first')?.calls).toBeUndefined()
  expect(known.get('second')?.calls?.get('call')).toBe('x'.repeat(160))
  children.acknowledgeStop('second')
  expect(known.get('second')).toMatchObject({ ended: 'stopped' })
  expect(known.get('second')?.calls).toBeUndefined()
})
