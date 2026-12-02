import { describe, expect, it } from 'vitest'
import { workerLifecycleResult } from './worker-lifecycle-result'
import type { RpcSuccess } from '../core'

const response = (result: unknown): RpcSuccess => ({
  id: 'native-call',
  ok: true,
  result,
  _meta: { runtimeId: 'host' }
})

describe('limited worker result settlement', () => {
  it('does not promote RPC completion, queued mail, or lifecycle rejection to accepted settlement', () => {
    expect(
      workerLifecycleResult('worker_done', 'r', response({ message: { id: 'queued' } }))
    ).toMatchObject({ ok: false, settlement: 'unknown' })
    const rejected = {
      lifecycle: { action: 'rejected', code: 'stale_dispatch', reason: 'Replaced' }
    }
    expect(workerLifecycleResult('worker_done', 'r', response(rejected))).toMatchObject({
      ok: false,
      settlement: 'rejected',
      code: 'stale_dispatch'
    })
    expect(
      workerLifecycleResult(
        'receipt',
        'r',
        response({ requestId: 'r', state: 'completed', receipt: rejected })
      )
    ).toMatchObject({ ok: false, state: 'completed', settlement: 'rejected' })
  })

  it('retains accepted failed outcomes and omits report bodies from receipt responses', () => {
    const receipt = {
      message: { body: 'x'.repeat(32768) },
      lifecycle: { action: 'failed', dispatchId: 'd', taskId: 't' }
    }
    const answer = workerLifecycleResult(
      'receipt',
      'r',
      response({ requestId: 'r', state: 'completed', receipt })
    )
    expect(answer).toEqual({
      ok: true,
      requestId: 'r',
      state: 'completed',
      settlement: 'accepted',
      outcome: 'failed',
      dispatchId: 'd',
      taskId: 't'
    })
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(512)
  })

  it('keeps absent and pending distinct from accepted, and rejects mismatched receipts', () => {
    for (const state of ['absent', 'pending']) {
      expect(workerLifecycleResult('receipt', 'r', response({ requestId: 'r', state }))).toEqual({
        ok: true,
        requestId: 'r',
        state,
        settlement: 'unknown'
      })
    }
    expect(
      workerLifecycleResult(
        'receipt',
        'r',
        response({
          requestId: 'other',
          state: 'completed',
          receipt: { lifecycle: { action: 'completed' } }
        })
      )
    ).toMatchObject({ ok: false, code: 'operation_unknown' })
  })
})
