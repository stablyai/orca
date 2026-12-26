import { expect, it } from 'vitest'
import { OrchestrationMailboxPointerState } from './mailbox-pointer-state'

it('points at older mail after an unconfirmed pointer that carried newer urgent mail', () => {
  const state = new OrchestrationMailboxPointerState()
  const flight = state.beginFlight('pty')
  flight.stagedMessageIds = ['urgent_9', 'normal_1']
  state.setWatermark('run:r', 9, 'pty', flight)
  const nextPage = [{ id: 'normal_2' }, { id: 'normal_3' }]
  expect(state.releaseSupersededWatermark('run:r', nextPage, 3, 'pty')).toBe(false)

  state.deactivateWatermark('run:r', 9, 'pty', flight)
  expect(state.releaseSupersededWatermark('run:r', [{ id: 'normal_1' }], 1, 'pty')).toBe(false)
  expect(state.releaseSupersededWatermark('run:r', nextPage, 3, 'pty')).toBe(true)
})
