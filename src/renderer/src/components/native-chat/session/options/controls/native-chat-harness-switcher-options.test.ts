import { expect, it } from 'vitest'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { liveHarnessOptionWrites } from './native-chat-harness-switcher-options'

const select = (id: string, currentValue: string): SessionOptionDescriptor => ({
  id,
  label: id,
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind: { type: 'select', currentValue, choices: [] }
})

it('writes the running agent’s model before its levels, and only what changed', () => {
  const fast: SessionOptionDescriptor = {
    ...select('fastMode', ''),
    kind: { type: 'boolean', currentValue: false }
  }
  const live = [select('effort', 'low'), fast, select('model', 'a'), select('mode', 'x')]
  const writes = liveHarnessOptionWrites(
    { effort: 'high', fastMode: 'true', model: 'b', mode: 'y', serviceTier: 'flex' },
    live
  )
  expect(writes.map(([row, value]) => [row.id, value])).toEqual([
    ['model', 'b'],
    ['effort', 'high'],
    ['fastMode', true]
  ])
  expect(liveHarnessOptionWrites({ model: 'a', effort: 'low' }, live)).toEqual([])
})
