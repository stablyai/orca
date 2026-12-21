import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  REFUSED_PROMPT_RETRY_MS,
  submitPointerThroughChannel
} from './mailbox-pointer-channel-submit'
import { OrchestrationMailboxPointerState } from './mailbox-pointer-state'

afterEach(() => {
  vi.useRealTimers()
})

// The PTY exits while a refused prompt's release fails: the mail was proven unsent, so its release goes on
// trying after the flight is retired instead of leaving the reservation pending.
it('keeps releasing refused mail after its flight is retired', async () => {
  vi.useFakeTimers()
  const state = new OrchestrationMailboxPointerState()
  const flight = state.beginFlight('pty-1')
  flight.stagedMessageIds.push('m-1')
  const db = new OrchestrationDb(':memory:')
  let failures = 2
  const release = vi.spyOn(db, 'releaseMailboxPointerEnter').mockImplementation(() => {
    if (failures-- > 0) {
      throw new Error('database is locked')
    }
  })
  const redrive = vi.fn()
  let refuse: (outcome: 'refused') => void = () => {}
  submitPointerThroughChannel({
    channel: () => new Promise((resolve) => (refuse = resolve)),
    text: 'pointer',
    ptyId: 'pty-1',
    processIncarnation: 'inc-1',
    terminalHandle: 'term-1',
    mailboxHandle: 'mbx-1',
    newestSequence: 1,
    flight,
    state,
    getDb: () => db,
    settle: () => {},
    redrive,
    ownsMailbox: () => true
  })
  refuse('refused')
  await vi.advanceTimersByTimeAsync(0)
  state.retirePty('pty-1')
  await vi.advanceTimersByTimeAsync(REFUSED_PROMPT_RETRY_MS * 2)
  expect(release).toHaveBeenCalledTimes(3)
  expect(redrive).toHaveBeenCalledWith('mbx-1', true)
  db.close()
})
