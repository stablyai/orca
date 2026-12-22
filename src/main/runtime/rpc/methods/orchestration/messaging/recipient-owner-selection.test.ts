import { describe, expect, it } from 'vitest'
import { createOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { ownerRunHasReader, selectBareRecipientOwner } from './recipient-owner-selection'

const CHAT = 'orca_session_id:chat-a'

const select = (senderCoordinates: boolean) =>
  selectBareRecipientOwner({
    handle: CHAT,
    senderRunId: 'run-r',
    boundRuns: () => [],
    dispatches: () => [],
    ownerRunIds: () => ['run-r'],
    chatRecipient: true,
    senderCoordinates: () => senderCoordinates,
    fallback: () => ({ ok: true, to: CHAT, runId: 'run-r' })
  })

describe('mail to a live chat from a Run it once coordinated', () => {
  it('follows the Run when a worker there sends it', () => {
    expect(select(false)).toEqual({ ok: true, to: 'run:run-r', runId: 'run-r' })
  })

  it("leaves the Run to reach the chat when that Run's coordinator sends it", () => {
    expect(select(true)).toEqual({ ok: true, to: CHAT, runId: undefined })
  })
})

describe('mail to a closed chat', () => {
  const closed = {
    ok: false as const,
    code: 'session_caller_not_live' as const,
    message: 'Agent session chat-a has ended: its chat was closed. No message was sent.',
    warning: {
      code: 'recipient_unreachable' as const,
      recipient: CHAT,
      message: 'Agent session chat-a has ended: its chat was closed. No message was sent.'
    }
  }
  const select = (ownerRunReadable: (runId: string) => boolean) =>
    selectBareRecipientOwner({
      handle: CHAT,
      senderRunId: 'run-r',
      boundRuns: () => [],
      dispatches: () => [],
      ownerRunIds: () => ['run-r'],
      ownerRunReadable,
      chatRecipient: true,
      fallback: () => closed
    })

  it('refuses when its former Run has no coordinator left to read the mailbox', () => {
    expect(select(() => false)).toEqual(closed)
  })

  it('follows its former Run when another chat now coordinates it', () => {
    expect(select(() => true)).toEqual({ ok: true, to: 'run:run-r', runId: 'run-r' })
  })

  const selectOwners = (
    ownerRunIds: string[],
    readable: (runId: string) => boolean,
    senderRunId: string | undefined
  ) =>
    selectBareRecipientOwner({
      handle: CHAT,
      senderRunId,
      boundRuns: () => [],
      dispatches: () => [],
      ownerRunIds: () => ownerRunIds,
      ownerRunReadable: readable,
      chatRecipient: true,
      fallback: () => closed
    })

  it("does not move a reply about an unreadable Run into another Run's mailbox", () => {
    expect(selectOwners(['run-a', 'run-b'], (id) => id === 'run-b', 'run-a')).toEqual(closed)
  })

  it('refuses instead of guessing among a closed chat’s mixed readable and unreadable Runs', () => {
    expect(selectOwners(['run-a', 'run-b'], (id) => id === 'run-b', undefined)).toEqual(closed)
  })

  it('keeps the original Run when it is the readable one', () => {
    expect(selectOwners(['run-a', 'run-b'], (id) => id === 'run-a', 'run-a')).toEqual({
      ok: true,
      to: 'run:run-a',
      runId: 'run-a'
    })
  })

  it('refuses a bound Run that only the closed chat still coordinates', () => {
    const live = { ok: true as const, to: CHAT, runId: 'run-bound' }
    const selectBound = (fallback: typeof closed | typeof live) =>
      selectBareRecipientOwner({
        handle: CHAT,
        senderRunId: 'run-bound',
        boundRuns: () => [{ id: 'run-bound' }],
        dispatches: () => [],
        ownerRunIds: () => ['run-bound'],
        ownerRunReadable: () => false,
        chatRecipient: true,
        fallback: () => fallback
      })
    expect(selectBound(closed)).toEqual(closed)
    expect(selectBound(live)).toEqual({ ok: true, to: 'run:run-bound', runId: 'run-bound' })
  })
})

describe('ownerRunHasReader', () => {
  const CLOSED_CHAT = createOrcaSessionId(() => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
  const OTHER_CHAT = createOrcaSessionId(() => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
  type OwnerRun = NonNullable<Parameters<typeof ownerRunHasReader>[0]>
  const run = (fields: Partial<OwnerRun> = {}): OwnerRun => ({
    coordinator_handle: null,
    coordinator_pane_key: null,
    coordinator_orca_session_id: CLOSED_CHAT,
    coordinator_orca_session_id_generation: 1,
    consumer_generation: 1,
    ...fields
  })

  it('is false for an unbound Run, a stale session binding, or one still bound to the closed chat itself', () => {
    expect(
      ownerRunHasReader(
        run({
          coordinator_orca_session_id: null,
          coordinator_orca_session_id_generation: null
        }),
        CLOSED_CHAT
      )
    ).toBe(false)
    expect(
      ownerRunHasReader(
        run({ coordinator_orca_session_id_generation: 1, consumer_generation: 2 }),
        OTHER_CHAT
      )
    ).toBe(false)
    expect(ownerRunHasReader(run(), CLOSED_CHAT)).toBe(false)
  })

  it('is true when another chat, a pane-only coordinator, or a terminal coordinates the Run', () => {
    expect(ownerRunHasReader(run(), OTHER_CHAT)).toBe(true)
    expect(
      ownerRunHasReader(
        run({
          coordinator_orca_session_id: null,
          coordinator_orca_session_id_generation: null,
          coordinator_pane_key: 'tab:pane'
        }),
        CLOSED_CHAT
      )
    ).toBe(true)
    expect(
      ownerRunHasReader(
        run({ coordinator_orca_session_id: null, coordinator_handle: 'term_1' }),
        CLOSED_CHAT
      )
    ).toBe(true)
  })
})
