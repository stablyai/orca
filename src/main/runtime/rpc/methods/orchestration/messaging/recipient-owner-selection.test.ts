import { describe, expect, it } from 'vitest'
import { selectBareRecipientOwner } from './recipient-owner-selection'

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

describe('reply to a deleted or closed chat with Run history', () => {
  const closed = {
    ok: false as const,
    code: 'session_caller_not_live' as const,
    message: 'Agent session chat-a has ended: its chat was closed.',
    warning: {
      code: 'recipient_unreachable' as const,
      recipient: CHAT,
      message: 'Agent session chat-a has ended: its chat was closed.'
    }
  }

  it('refuses instead of parking in a retired Run', () => {
    expect(
      selectBareRecipientOwner({
        handle: CHAT,
        senderRunId: 'run-home',
        boundRuns: () => [],
        dispatches: () => [],
        ownerRunIds: () => ['run-old'],
        chatRecipient: true,
        forReply: true,
        hasOtherCoordinator: () => false,
        fallback: () => closed
      })
    ).toEqual(closed)
  })

  it('refuses instead of misrouting a question reply into a handed-over Run', () => {
    expect(
      selectBareRecipientOwner({
        handle: CHAT,
        senderRunId: 'run-home',
        boundRuns: () => [],
        dispatches: () => [],
        ownerRunIds: () => ['run-old'],
        chatRecipient: true,
        forReply: true,
        hasOtherCoordinator: () => true,
        fallback: () => closed
      })
    ).toEqual(closed)
  })

  it('refuses instead of parking in a Run still bound to the closed chat', () => {
    expect(
      selectBareRecipientOwner({
        handle: CHAT,
        senderRunId: 'run-home',
        boundRuns: () => [{ id: 'run-old' }],
        dispatches: () => [],
        ownerRunIds: () => ['run-old'],
        chatRecipient: true,
        forReply: true,
        hasOtherCoordinator: () => false,
        fallback: () => closed
      })
    ).toEqual(closed)
  })

  it('refuses instead of looping back when the replier now coordinates that Run', () => {
    expect(
      selectBareRecipientOwner({
        handle: CHAT,
        senderRunId: 'run-old',
        boundRuns: () => [],
        dispatches: () => [],
        ownerRunIds: () => ['run-old'],
        chatRecipient: true,
        forReply: true,
        senderCoordinates: () => true,
        hasOtherCoordinator: () => true,
        fallback: () => closed
      })
    ).toEqual(closed)
  })

  it('still follows a handed-over Run for a worker replying inside that Run', () => {
    expect(
      selectBareRecipientOwner({
        handle: CHAT,
        senderRunId: 'run-old',
        boundRuns: () => [],
        dispatches: () => [],
        ownerRunIds: () => ['run-old'],
        chatRecipient: true,
        forReply: true,
        senderCoordinates: () => false,
        hasOtherCoordinator: () => true,
        fallback: () => closed
      })
    ).toEqual({ ok: true, to: 'run:run-old', runId: 'run-old' })
  })

  it('still follows a Run bound to a closed coordinator chat for a worker replying inside that Run', () => {
    expect(
      selectBareRecipientOwner({
        handle: CHAT,
        senderRunId: 'run-old',
        boundRuns: () => [{ id: 'run-old' }],
        dispatches: () => [],
        ownerRunIds: () => ['run-old'],
        chatRecipient: true,
        forReply: true,
        senderCoordinates: () => false,
        hasOtherCoordinator: () => false,
        fallback: () => closed
      })
    ).toEqual({ ok: true, to: 'run:run-old', runId: 'run-old' })
  })
})
