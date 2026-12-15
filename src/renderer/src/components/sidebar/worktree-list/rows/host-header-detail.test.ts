// A WSL host its paired machine stopped idle reads "Asleep"; a suspended VM keeps its own word.
import { expect, it } from 'vitest'
import { getHostHeaderDetail } from './host-header-detail'

const row = { kind: 'runtime' as const, detail: 'WSL host', health: 'suspended' as const }

it('names a WSL host asleep on its machine as asleep, and never warns', () => {
  expect(getHostHeaderDetail(row)).toEqual({ text: 'Asleep', isWarning: false })
  expect(getHostHeaderDetail({ ...row, vmState: 'suspended' })).toEqual({
    text: 'Suspended',
    isWarning: false
  })
})
