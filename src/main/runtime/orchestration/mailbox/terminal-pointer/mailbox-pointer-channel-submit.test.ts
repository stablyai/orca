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
// the pointer would be typed, so a person's draft holds it as it would have held the typed path.
it('types no pointer into a held terminal when the admitted channel is gone by staging', () => {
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
    redrive: () => {}
  })
  expect(writePty).not.toHaveBeenCalled()
  expect(db.getPendingMailboxPointerMessages('term-1')).toEqual([])
  db.close()
})
