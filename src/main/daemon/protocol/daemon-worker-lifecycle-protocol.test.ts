import { describe, expect, it } from 'vitest'
import {
  parseWorkerLifecycleControl,
  parseWorkerLifecycleEvent,
  parseWorkerLifecyclePlan
} from './daemon-worker-lifecycle-protocol'

const identity = { launchId: 'launch-1', sessionId: 'session-1', incarnationId: 'incarnation-1' }

describe('worker lifecycle daemon admission', () => {
  it('accepts the bounded report but rejects worker-supplied authority and mixed operations', () => {
    const request = {
      type: 'request',
      id: 'r1',
      operation: 'worker_done',
      requestId: 'done-1',
      outcome: 'succeeded',
      body: 'x'.repeat(32768)
    }
    expect(parseWorkerLifecycleEvent({ ...identity, kind: 'request', request }).kind).toBe(
      'request'
    )
    for (const extra of [
      { from: 'owner' },
      { taskId: 'other' },
      { body: 'é'.repeat(16385) },
      { outcome: 'accepted' }
    ]) {
      expect(() =>
        parseWorkerLifecycleEvent({
          ...identity,
          kind: 'request',
          request: { ...request, ...extra }
        })
      ).toThrow()
    }
    expect(() =>
      parseWorkerLifecycleControl({ ...identity, action: 'activate', command: 'run' })
    ).toThrow()
  })

  it('requires explicit absolute host paths and a boolean host verdict', () => {
    const plan = {
      launchId: 'launch-1',
      helperPath: '/app/helper',
      socketRoot: '/app/private',
      codexNativePath: '/bin/codex',
      launcherPaths: []
    }
    expect(parseWorkerLifecyclePlan(plan)).toEqual(plan)
    expect(() => parseWorkerLifecyclePlan({ ...plan, helperPath: './helper' })).toThrow()
    expect(() => parseWorkerLifecyclePlan({ ...plan, token: 'not-authority' })).toThrow()
    expect(() =>
      parseWorkerLifecycleControl({
        ...identity,
        action: 'response',
        id: 'r1',
        result: { ok: 'true' }
      })
    ).toThrow()
    expect(() =>
      parseWorkerLifecycleControl({
        ...identity,
        action: 'response',
        id: 'r1',
        result: { ok: true, body: 'x'.repeat(65536) }
      })
    ).toThrow()
  })

  it('preserves bounded bidirectional requests and refuses caller-selected authority', () => {
    const requests = [
      { operation: 'heartbeat', requestId: 'heartbeat-1' },
      { operation: 'check', requestId: 'check-1' },
      { operation: 'check', requestId: 'check-2', waitMs: 0 },
      { operation: 'check', requestId: 'check-3', waitMs: 60000 },
      { operation: 'ask', requestId: 'ask-1', question: 'é'.repeat(16384) },
      { operation: 'ask_resume', requestId: 'resume-1', questionId: 'question-1' },
      { operation: 'ask_resume', requestId: 'resume-2', questionId: 'q'.repeat(128), waitMs: 60000 }
    ]
    for (const fields of requests) {
      const request = { type: 'request', id: 'r1', ...fields }
      const event = { ...identity, kind: 'request', request }
      expect(parseWorkerLifecycleEvent(event)).toEqual(event)
      for (const field of ['from', 'to', 'run', 'taskId', 'dispatchId', 'terminal', 'payload']) {
        expect(() =>
          parseWorkerLifecycleEvent({ ...event, request: { ...request, [field]: 'other' } })
        ).toThrow()
      }
      expect(() => parseWorkerLifecycleEvent({ ...event, token: 'other' })).toThrow()
    }
    expect(() =>
      parseWorkerLifecycleEvent({
        ...identity,
        kind: 'request',
        request: { type: 'request', id: 'r1', operation: 'reply', requestId: 'r', body: 'answer' }
      })
    ).toThrow()
  })

  it('rejects invalid wait, question, correlation ID, and mixed operation fields', () => {
    const admit = (fields: Record<string, unknown>): unknown =>
      parseWorkerLifecycleEvent({
        ...identity,
        kind: 'request',
        request: { type: 'request', id: 'r1', requestId: 'r', ...fields }
      })
    for (const operation of ['check', 'ask_resume']) {
      const fields = operation === 'check' ? { operation } : { operation, questionId: 'q' }
      for (const waitMs of [-1, 60001, 0.5, true, '0', null]) {
        expect(() => admit({ ...fields, waitMs })).toThrow()
      }
      expect(() => admit({ ...fields, question: 'wrong operation' })).toThrow()
    }
    for (const question of ['', ' \n\t', `${'é'.repeat(16384)}x`, 123, null]) {
      expect(() => admit({ operation: 'ask', question })).toThrow()
    }
    for (const questionId of ['', 'q\nnext', 'é', 'q'.repeat(129), 123, null]) {
      expect(() => admit({ operation: 'ask_resume', questionId })).toThrow()
    }
    expect(() => admit({ operation: 'ask_resume' })).toThrow()
    expect(() => admit({ operation: 'ask', question: 'q', waitMs: 0 })).toThrow()
    expect(() => admit({ operation: 'heartbeat', waitMs: 0 })).toThrow()
    expect(() => admit({ operation: 'check', questionId: 'q' })).toThrow()
  })

  it('reserves the native MCP envelope budget before accepting a host response', () => {
    const makeControl = (body: string): unknown => ({
      ...identity,
      action: 'response',
      id: 'r1',
      result: { ok: true, body }
    })
    const overhead = Buffer.byteLength(JSON.stringify({ ok: true, body: '' }))
    const maximum = '/'.repeat(63 * 1024 - overhead)
    expect(parseWorkerLifecycleControl(makeControl(maximum))).toEqual(makeControl(maximum))
    const oversized = makeControl(`${maximum}x`)
    expect(Buffer.byteLength(JSON.stringify(oversized))).toBeLessThan(65536)
    expect(() => parseWorkerLifecycleControl(oversized)).toThrow()
    const multibyte = makeControl('é'.repeat(Math.floor((63 * 1024 - overhead) / 2) + 1))
    expect(() => parseWorkerLifecycleControl(multibyte)).toThrow()
  })
})
