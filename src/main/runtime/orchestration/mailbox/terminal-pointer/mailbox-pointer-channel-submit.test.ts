import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  REFUSED_PROMPT_RETRY_MS,
  submitPointerThroughChannel
} from './mailbox-pointer-channel-submit'
import { OrchestrationMailboxPointerState } from './mailbox-pointer-state'
import { stageOrchestrationMailboxPointer } from './mailbox-pointer-stage'
import type { PointerDeliveryDependencies } from './mailbox-pointer-delivery-contract'
import type { OrchestrationMessageWaiter } from './mailbox-pointer-eligibility'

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

// The hold admitted the mail for a live prompt channel, then the channel went stale before staging:
// the pointer would be typed, so a person's draft holds it, and a failed release must not let
// recovery mark the unsent mail delivered.
it('types no pointer into a held terminal when the admitted channel is gone by staging', async () => {
  vi.useFakeTimers()
  const db = new OrchestrationDb(':memory:')
  const message = db.insertMessage({
    from: 'term_worker',
    to: 'term-1',
    subject: 's',
    type: 'status'
  })
  const terminal = {
    ptyId: 'pty-1',
    handle: 'term-1',
    paneKeys: [],
    lastAgentStatus: 'idle' as const,
    lastAgentStatusObservedLive: true
  }
  const state = new OrchestrationMailboxPointerState()
  const writePty = vi.fn(() => ({ outcome: 'accepted' as const }))
  const release = db.releaseMailboxPointerEnter.bind(db)
  let failures = 1
  vi.spyOn(db, 'releaseMailboxPointerEnter').mockImplementation((...releaseArgs) => {
    if (failures-- > 0) {
      throw new Error('database is locked')
    }
    return release(...releaseArgs)
  })
  const redrive = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: staging before its write reads only these deps.
  const deps = {
    getDb: () => db,
    resolveSubmitTarget: () => ({ terminal, processIncarnation: 'inc-1' }),
    getMessageWaiters: () => undefined,
    getCliCommand: () => 'orca' as const,
    resolvePromptChannel: () => null,
    isPtyHeldForTypedPointer: () => true,
    writePty
  } as unknown as PointerDeliveryDependencies<OrchestrationMessageWaiter>
  stageOrchestrationMailboxPointer({
    deps,
    state,
    terminal,
    mailboxHandle: 'term-1',
    messages: [db.getMessageById(message.id)!],
    newestSequence: db.getMessageById(message.id)!.sequence,
    settle: (ptyId, flight) => void state.settleFlight(ptyId, flight),
    redrive
  })
  expect(writePty).not.toHaveBeenCalled()
  expect(state.hasFlight('pty-1')).toBe(true)
  await vi.advanceTimersByTimeAsync(REFUSED_PROMPT_RETRY_MS)
  expect(db.getPendingMailboxPointerMessages('term-1')).toEqual([])
  expect(db.getMessageById(message.id)!.delivered_at).toBeNull()
  expect(redrive).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(REFUSED_PROMPT_RETRY_MS)
  expect(redrive).toHaveBeenCalledWith('term-1', true)
  db.close()
})

// A Run moved between the plugin taking its notice and acknowledging it: the old terminal saw the
// notice, but the new owner must still be pointed at the unread mail.
it('leaves mail undelivered when its mailbox moved before the notice was acknowledged', async () => {
  const db = new OrchestrationDb(':memory:')
  const message = db.insertMessage({
    from: 'term_worker',
    to: 'term-1',
    subject: 's',
    type: 'status'
  })
  const target = { ptyId: 'pty-1', processIncarnation: 'inc-1' }
  expect(db.stageMailboxPointerEnter([message.id], target)).toBe(true)
  expect(db.markMailboxPointerWriteAttempted([message.id], target)).toBe(true)
  const state = new OrchestrationMailboxPointerState()
  const flight = state.beginFlight('pty-1')
  flight.stagedMessageIds.push(message.id)
  let owns = true
  submitPointerThroughChannel({
    channel: async (_text, isCurrent) => {
      expect(isCurrent()).toBe(true)
      owns = false
      return 'submitted'
    },
    text: 'pointer',
    ...target,
    terminalHandle: 'term-1',
    mailboxHandle: 'term-1',
    newestSequence: message.sequence,
    flight,
    state,
    getDb: () => db,
    settle: (ptyId, settled) => void state.settleFlight(ptyId, settled),
    redrive: () => {},
    ownsMailbox: () => owns
  })
  await vi.waitFor(() => expect(state.hasFlight('pty-1')).toBe(false))
  const row = db.getMessageById(message.id)!
  expect(row.delivered_at).toBeNull()
  expect(row.pointer_enter_pending).toBe(0)
  db.close()
})
