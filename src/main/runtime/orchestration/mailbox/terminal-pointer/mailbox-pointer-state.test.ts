import { expect, it } from 'vitest'
import { OrchestrationMailboxPointerState } from './mailbox-pointer-state'

it('retires the current take after an in-flight Enter settles', () => {
  const state = new OrchestrationMailboxPointerState()
  const flight = state.beginFlight('pty-mailbox')

  state.markTakeRetired('pty-mailbox')

  expect(flight.retireTake).toBe(true)
})
