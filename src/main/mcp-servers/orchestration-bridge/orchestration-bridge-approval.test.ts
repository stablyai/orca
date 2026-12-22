import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationBridgeApprovals } from './orchestration-bridge-approval'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

let answer: 'allowed' | 'cancelled'
const request = (approvals: OrchestrationBridgeApprovals, signal = new AbortController().signal) =>
  approvals
    .request({ sessionId: 's', digest: 'd', question: { message: 'm', detail: 'd' } }, signal)
    .then(({ outcome }) => outcome)

it('lets a chat ask again after five minutes, and forgets refusals after a yes', async () => {
  const approvals = new OrchestrationBridgeApprovals(async () => answer)
  answer = 'cancelled'
  await request(approvals)
  await request(approvals)
  answer = 'allowed'
  expect(await request(approvals)).toBe('sent_once')
  answer = 'cancelled'
  for (let turn = 0; turn < 3; turn += 1) {
    expect(await request(approvals)).toBe('cancelled')
  }
  vi.advanceTimersByTime(299_999)
  expect(await request(approvals)).toBe('cooling_down')
  vi.advanceTimersByTime(1)
  expect(await request(approvals)).toBe('cancelled')
})

it('does not hold old refusals or interrupted questions against a chat', async () => {
  const approvals = new OrchestrationBridgeApprovals(async () => answer)
  answer = 'cancelled'
  await request(approvals)
  await request(approvals)
  vi.advanceTimersByTime(300_000)
  expect(await request(approvals)).toBe('cancelled')
  for (let turn = 0; turn < 3; turn += 1) {
    expect(await request(approvals, AbortSignal.abort())).toBe('disconnected')
  }
  expect(await request(approvals)).toBe('cancelled')
})
