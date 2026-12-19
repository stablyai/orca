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

describe('mail to a chat a person closed', () => {
  const message = `Agent session ${CHAT} has ended: its chat was closed. No message was sent.`
  const ended = (ownerRunReadable: (runId: string) => boolean) =>
    selectBareRecipientOwner({
      handle: CHAT,
      senderRunId: 'run-other',
      boundRuns: () => [],
      dispatches: () => [],
      ownerRunIds: () => ['run-r'],
      chatRecipient: true,
      ownerRunReadable,
      fallback: () => ({
        ok: false,
        code: 'session_caller_not_live',
        message,
        warning: { code: 'recipient_unreachable', recipient: CHAT, message }
      })
    })

  it('refuses instead of holding the mail in a Run nobody reads now', () => {
    expect(ended(() => false)).toMatchObject({ ok: false, code: 'session_caller_not_live' })
  })

  it('still follows a Run that has been handed over to a chat that reads it', () => {
    expect(ended(() => true)).toEqual({ ok: true, to: 'run:run-r', runId: 'run-r' })
  })
})
