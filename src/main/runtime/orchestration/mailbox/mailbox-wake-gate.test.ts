import { describe, expect, it } from 'vitest'
import { decideMailboxWake } from './mailbox-wake-gate'

type WakeMessage = Parameters<typeof decideMailboxWake>[0]['messages'][number]

const first = Date.parse('2026-11-03T12:00:00Z')
const status: WakeMessage = {
  type: 'status',
  priority: 'normal',
  payload: null,
  created_at: '2026-11-03 12:00:00'
}
const batch = {
  mailboxHandle: 'run:run_review',
  policy: { wakeEvery: 3, wakeDeadlineMs: 60_000 },
  messages: [status],
  nowMs: first
}

describe('mailbox wake gate', () => {
  it('anchors a partial batch to its first persisted arrival, even after a restart or reordering', () => {
    const later = { ...status, created_at: '2026-11-03T12:00:50Z' }
    const pending = { ...batch, messages: [later, status] }
    const wait = { kind: 'wait', deadlineAtMs: first + 60_000 }
    expect(decideMailboxWake(batch)).toEqual(wait)
    expect(decideMailboxWake({ ...pending, nowMs: first + 59_999 })).toEqual(wait)
    expect(decideMailboxWake({ ...pending, nowMs: first + 60_000 })).toEqual({
      kind: 'wake',
      reason: 'deadline'
    })
    expect(decideMailboxWake({ ...pending, messages: [], nowMs: first + 70_000 })).toEqual({
      kind: 'empty'
    })
  })

  it('keeps unconfigured and dispatch mail on the existing delivery path', () => {
    expect(decideMailboxWake({ ...batch, policy: undefined })).toEqual({ kind: 'default' })
    expect(decideMailboxWake({ ...batch, mailboxHandle: 'dispatch:worker' })).toEqual({
      kind: 'default'
    })
  })

  it('releases the batch for actionable mail without counting it towards the threshold', () => {
    const bypass: Partial<WakeMessage>[] = [
      { type: 'question' },
      { type: 'escalation' },
      { type: 'decision_gate' },
      { reply_to: 'msg_asked' },
      { type: 'worker_done', payload: '{"outcome":"failed"}' },
      { priority: 'high' },
      { priority: 'urgent' }
    ]
    for (const row of bypass) {
      const messages = [status, { ...status, ...row }]
      expect(decideMailboxWake({ ...batch, messages })).toEqual({ kind: 'wake', reason: 'bypass' })
    }
  })

  it('counts successes and malformed reports as routine mail until quorum', () => {
    const success: WakeMessage = {
      ...status,
      type: 'worker_done',
      payload: '{"outcome":"succeeded"}'
    }
    const malformed = { ...success, payload: 'outcome: failed' }
    const bot = { ...batch, mailboxHandle: 'orca_session_id:bot' }
    expect(decideMailboxWake({ ...bot, messages: [success, malformed] })).toEqual({
      kind: 'wait',
      deadlineAtMs: first + 60_000
    })
    expect(decideMailboxWake({ ...bot, messages: [success, malformed, status] })).toEqual({
      kind: 'wake',
      reason: 'threshold'
    })
  })
})
