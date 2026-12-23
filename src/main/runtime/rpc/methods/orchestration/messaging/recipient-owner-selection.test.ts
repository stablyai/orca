import { describe, expect, it } from 'vitest'
import { selectBareRecipientOwner } from './recipient-owner-selection'

const CHAT = 'orca_session_id:chat-a'

const select = (
  senderCoordinates: boolean | undefined,
  options?: {
    chatRecipient?: boolean
    directHandBack?: boolean
    senderRunId?: string | undefined
    hasSenderRunId?: boolean
    fallback?: () => ReturnType<typeof selectBareRecipientOwner>
  }
) =>
  selectBareRecipientOwner({
    handle: CHAT,
    senderRunId: options?.hasSenderRunId ? options.senderRunId : 'run-r',
    boundRuns: () => [],
    dispatches: () => [],
    ownerRunIds: () => ['run-r'],
    chatRecipient: options?.chatRecipient ?? true,
    directHandBack: options?.directHandBack,
    senderCoordinates: senderCoordinates === undefined ? undefined : () => senderCoordinates,
    fallback: options?.fallback ?? (() => ({ ok: true, to: CHAT, runId: 'run-r' }))
  })

describe('mail to a live chat or plain terminal from a Run it once coordinated', () => {
  it('follows the Run when a worker there sends it', () => {
    expect(select(false)).toEqual({ ok: true, to: 'run:run-r', runId: 'run-r' })
  })

  it("leaves the Run to reach the recipient when that Run's coordinator sends it", () => {
    expect(select(true)).toEqual({ ok: true, to: CHAT, runId: undefined })
    expect(select(true, { chatRecipient: false, directHandBack: true })).toEqual({
      ok: true,
      to: CHAT,
      runId: undefined
    })
  })

  it('keeps following the Run for non-coordinator senders addressing a live plain terminal', () => {
    expect(
      select(undefined, {
        chatRecipient: false,
        directHandBack: true,
        hasSenderRunId: true,
        senderRunId: undefined
      })
    ).toEqual({ ok: true, to: 'run:run-r', runId: 'run-r' })
    expect(
      select(false, {
        chatRecipient: false,
        directHandBack: true,
        hasSenderRunId: true,
        senderRunId: 'run-other'
      })
    ).toEqual({ ok: true, to: 'run:run-r', runId: 'run-r' })
  })

  it('keeps following the Run for non-direct recipients even when the coordinator sends it', () => {
    expect(select(true, { chatRecipient: false, directHandBack: false })).toEqual({
      ok: true,
      to: 'run:run-r',
      runId: 'run-r'
    })
  })

  it('keeps following the Run once the direct recipient is closed', () => {
    const unreachable = {
      ok: false as const,
      code: 'terminal_not_found' as const,
      message: 'gone',
      warning: { code: 'recipient_unreachable' as const, recipient: CHAT, message: 'gone' }
    }
    expect(select(true, { fallback: () => unreachable })).toEqual({
      ok: true,
      to: 'run:run-r',
      runId: 'run-r'
    })
  })

  it('preserves explicit Run mismatch validation when a direct recipient has a historical owner', () => {
    const selectExplicit = (explicitRunId: string) =>
      selectBareRecipientOwner({
        handle: 'term_x',
        senderRunId: explicitRunId,
        explicitRunId,
        boundRuns: () => [],
        dispatches: () => [],
        ownerRunIds: () => ['run-other'],
        chatRecipient: true,
        fallback: () => ({ ok: true, to: 'term_x', runId: explicitRunId })
      })

    expect(selectExplicit('run-mine')).toMatchObject({
      ok: false,
      code: 'recipient_run_mismatch'
    })
    expect(selectExplicit('run-other')).toEqual({
      ok: true,
      to: 'run:run-other',
      runId: 'run-other'
    })
  })
})
