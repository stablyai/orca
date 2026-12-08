import { expect, it } from 'vitest'
import { StructuredAgentSessionStartupAttempts } from './structured-agent-session-startup-attempt'

const make = () =>
  new StructuredAgentSessionStartupAttempts({
    expire: () => {},
    now: () => 0
  })

it('backoffState returns zero delay and no circuit when there are no consecutive failures', () => {
  const attempts = make()
  expect(attempts.backoffState('s1')).toEqual({ delayMs: 0, circuitOpen: false })
})

it('backoffState escalates through 250ms, 1s, 5s, 15s for failures 1–4', () => {
  const attempts = make()
  const sessionId = 's1'
  const child = { generation: 'g1', fence: 1 }

  for (const expected of [250, 1000, 5000, 15000]) {
    attempts.begin(sessionId, 'a1')
    attempts.childEnded(sessionId, child, { byOrca: true, failure: { kind: 'rejected' } as never })
    expect(attempts.backoffState(sessionId)).toEqual({ delayMs: expected, circuitOpen: false })
  }
})

it('backoffState opens the circuit on the 5th consecutive failure', () => {
  const attempts = make()
  const sessionId = 's1'
  const child = { generation: 'g1', fence: 1 }

  for (let i = 0; i < 5; i++) {
    attempts.begin(sessionId, 'a1')
    attempts.childEnded(sessionId, child, { byOrca: true, failure: { kind: 'rejected' } as never })
  }
  expect(attempts.backoffState(sessionId)).toEqual({ delayMs: 0, circuitOpen: true })
})

it('ready clears the consecutive failure counter', () => {
  const attempts = make()
  const sessionId = 's1'
  const child = { generation: 'g1', fence: 1 }

  attempts.begin(sessionId, 'a1')
  attempts.published(sessionId, 'a1', child)
  attempts.childEnded(sessionId, child, { byOrca: true, failure: { kind: 'rejected' } as never })
  expect(attempts.backoffState(sessionId).delayMs).toBe(250)

  attempts.begin(sessionId, 'a2')
  attempts.published(sessionId, 'a2', child)
  attempts.ready(sessionId, child)
  expect(attempts.backoffState(sessionId)).toEqual({ delayMs: 0, circuitOpen: false })
})

it('resetBackoff clears the consecutive failure counter', () => {
  const attempts = make()
  const sessionId = 's1'
  const child = { generation: 'g1', fence: 1 }

  for (let i = 0; i < 3; i++) {
    attempts.begin(sessionId, 'a1')
    attempts.childEnded(sessionId, child, { byOrca: true, failure: { kind: 'rejected' } as never })
  }
  expect(attempts.backoffState(sessionId).delayMs).toBe(5000)

  attempts.resetBackoff(sessionId)
  expect(attempts.backoffState(sessionId)).toEqual({ delayMs: 0, circuitOpen: false })
})

it('dispose clears all backoff state', () => {
  const attempts = make()
  const sessionId = 's1'
  const child = { generation: 'g1', fence: 1 }

  for (let i = 0; i < 5; i++) {
    attempts.begin(sessionId, 'a1')
    attempts.childEnded(sessionId, child, { byOrca: true, failure: { kind: 'rejected' } as never })
  }
  expect(attempts.backoffState(sessionId).circuitOpen).toBe(true)

  attempts.dispose()
  expect(attempts.backoffState(sessionId)).toEqual({ delayMs: 0, circuitOpen: false })
})

it('backoff is tracked per session independently', () => {
  const attempts = make()
  const child = { generation: 'g1', fence: 1 }

  attempts.begin('s1', 'a1')
  attempts.childEnded('s1', child, { byOrca: true, failure: { kind: 'rejected' } as never })
  attempts.begin('s1', 'a1')
  attempts.childEnded('s1', child, { byOrca: true, failure: { kind: 'rejected' } as never })

  attempts.begin('s2', 'a1')
  attempts.childEnded('s2', child, { byOrca: true, failure: { kind: 'rejected' } as never })

  expect(attempts.backoffState('s1').delayMs).toBe(1000)
  expect(attempts.backoffState('s2').delayMs).toBe(250)
})
