import { describe, expect, it } from 'vitest'
import { CLOUD_BOTS_RUN_WIRE_FIXTURES } from '../../../src/shared/cloud-bots/cloud-bots-run-wire-fixtures'
import { RunBoard } from '../../../src/shared/cloud-bots/cloud-bots-board-wire'
import { RunDetail } from '../../../src/shared/cloud-bots/cloud-bots-run-wire'
import type { Translate } from '../i18n/mobile-i18n'
import { boardPollMs } from './cloud-bots-poll'
import {
  canCancelMerge,
  canFollowUp,
  canStop,
  capabilityLine,
  failureMessage,
  failureState,
  reviewLink,
  runPhaseLabel,
  safeReviewUrl,
  summarizeBoard,
  taskStateLabel,
  waitReasonLabel
} from './cloud-bots-display'
import { retryableRequestIds } from './cloud-bots-request-id'

const t: Translate = (_key, fallback, options) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => {
    const value: unknown = options?.[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  })

const board = RunBoard.parse(CLOUD_BOTS_RUN_WIRE_FIXTURES.RunBoard[0])
const run = RunDetail.parse(CLOUD_BOTS_RUN_WIRE_FIXTURES.RunDetail[0])

describe('cloud bots display', () => {
  it('names phases, waits and task states in the desktop’s words', () => {
    expect(runPhaseLabel('waiting_host', t)).toBe('Waiting for your computer')
    expect(runPhaseLabel('delivery_failed', t)).toBe('Reply not delivered')
    expect(runPhaseLabel('waiting_review', t)).toBe('Waiting for review')
    expect(runPhaseLabel('unknown', t)).toBe('Updating')
    expect(waitReasonLabel('task:api', t)).toBe('Waiting on api')
    expect(waitReasonLabel('unknown', t)).toBeNull()
    expect(taskStateLabel('no_code', t)).toBe('No code changes')
  })

  it('summarizes the swarm board read-only', () => {
    expect(summarizeBoard(board)).toEqual({
      total: 2,
      done: 0,
      running: 1,
      waiting: 1,
      failed: 0,
      blocked: [{ taskKey: 'integrate', title: 'Integrate', reason: 'waiting on api' }],
      workers: { active: 2, queued: 1, max: 4 },
      integration: { taskKey: 'integrate', state: 'planned' },
      pullRequestUrl: null,
      merge: { state: 'blocked', blockers: ['ci/test'] }
    })
  })

  it('offers only what the server’s capabilities allow', () => {
    const live = { phase: 'working', me: { capabilities: ['ask', 'inspect'] } }
    expect(canFollowUp(live)).toBe(true)
    expect(canStop(live)).toBe(false)
    expect(canStop({ ...live, me: { capabilities: ['operate'] } })).toBe(true)
    expect(canStop({ ...live, me: { capabilities: ['operate'] }, stop: { requestedAt: 1 } })).toBe(
      false
    )
    expect(canFollowUp({ ...live, phase: 'finished' })).toBe(false)
    expect(canCancelMerge({ me: { capabilities: ['inspect'] } })).toBe(false)
    expect(capabilityLine(['ask', 'inspect', 'unknown'], t)).toBe('You can ask, see runs')
    expect(capabilityLine([], t)).toBe('View only')
  })

  it('links only a GitHub pull request as the review surface', () => {
    expect(reviewLink(run)).toBe('https://github.com/acme/payments/pull/12')
    expect(reviewLink({ publications: [] })).toBeNull()
    expect(safeReviewUrl('https://github.com/acme/payments/pull/12')).toBe(
      'https://github.com/acme/payments/pull/12'
    )
    expect(safeReviewUrl('javascript:alert(1)')).toBeNull()
    expect(safeReviewUrl('https://evil.example/acme/pull/12')).toBeNull()
    expect(safeReviewUrl('https://github.com.evil.example/pull/12')).toBeNull()
    expect(safeReviewUrl('https://user:pw@github.com/acme/pull/12')).toBeNull()
    expect(safeReviewUrl('http://github.com/acme/pull/12')).toBeNull()
  })

  it('says the same thing for a denied run and a missing one', () => {
    expect(failureState({ code: 'not_found', status: 404 })).toBe('not_found')
    expect(failureState({ code: 'capability_required', status: 403 })).toBe('forbidden')
    expect(failureState({ code: 'forbidden', status: 403, desktopOnly: true })).toBe('desktop_only')
    expect(failureState({ code: 'team_required', status: 403 })).toBe('team_required')
    expect(failureState({ code: 'unauthenticated', status: 401 })).toBe('signed_out')
    expect(failureState({ code: 'unreachable', status: null })).toBe('offline')
    expect(failureMessage('not_found', t)).toBe(
      'You don’t have access to this run, or it no longer exists.'
    )
  })

  it('reuses a request id for a retry of the same text, and only then', () => {
    let n = 0
    const ids = retryableRequestIds(() => `id-${++n}`)
    expect(ids.idFor('hello')).toBe('id-1')
    expect(ids.idFor('hello')).toBe('id-1')
    expect(ids.idFor('hello again')).toBe('id-2')
    ids.settled()
    expect(ids.idFor('hello again')).toBe('id-3')
  })
  it('polls the board only while focused and live, and never after a 403 or 404', () => {
    expect(boardPollMs({ focused: true, live: true })).toBe(1_000)
    expect(boardPollMs({ focused: true, live: true, status: 503 })).toBe(1_000)
    expect(boardPollMs({ focused: false, live: true })).toBe(false)
    expect(boardPollMs({ focused: true, live: false })).toBe(false)
    expect(boardPollMs({ focused: true, live: true, status: 404 })).toBe(false)
    expect(boardPollMs({ focused: true, live: true, status: 403 })).toBe(false)
  })
})
