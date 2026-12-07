import { knowledgeRemoteOperationSchema } from '../../shared/knowledge/knowledge-remote-protocol'
import { expect, it } from 'vitest'
import { KnowledgeRemoteCalls } from './knowledge-remote-calls'
import {
  RemoteKnowledgeTransfer,
  remoteKnowledgeBytes,
  remoteKnowledgeChunk
} from './knowledge-remote-transfer'

const context = {
  dispatchId: 'ctx_worker',
  rootDispatchId: 'ctx_root',
  conversationId: 'peerconv_seeded',
  peerRunId: 'run_peer',
  peerFingerprint: 'paired-home',
  assertCurrent: () => {}
}

it('delivers large requests and responses only to the captured paired home, preserving repeated response prefixes', async () => {
  const broker = new KnowledgeRemoteCalls(() => {})
  try {
    const pending = broker.submit(
      {
        operation: 'memoryContext',
        input: { at: 0, includeIndex: false, message: '𐐷'.repeat(50000) }
      },
      { ...context, memoryFlush: { flushId: '123e4567-e89b-42d3-a456-426614174099' } }
    )
    expect(broker.list('other-home')).toEqual([])
    const [call] = broker.list('paired-home')
    expect(call.rootDispatchId).toBe('ctx_root')
    expect(call.memoryFlush).toEqual({ flushId: '123e4567-e89b-42d3-a456-426614174099' })
    expect(call.total).toBeGreaterThan(128 * 1024)
    expect(() => broker.read('other-home', call.callId, 0)).toThrow('paired home')
    const request = new RemoteKnowledgeTransfer()
    let bytes: Buffer | null = null
    while (!bytes) {
      bytes = request.accept(broker.read('paired-home', call.callId, request.offset))
    }
    expect(JSON.parse(bytes.toString('utf8')).input.message).toBe('𐐷'.repeat(50000))
    expect(JSON.parse(bytes.toString('utf8'))).not.toHaveProperty('memoryFlush')
    expect(
      knowledgeRemoteOperationSchema.safeParse({
        operation: 'query',
        input: { operation: 'status' },
        memoryFlush: call.memoryFlush
      }).success
    ).toBe(false)
    const result = { evidence: '𐐷 verified\n'.repeat(40000) }
    const response = remoteKnowledgeBytes({ ok: true, value: result })
    const first = remoteKnowledgeChunk(response, 0)
    expect(() => broker.respond('other-home', call.callId, first)).toThrow('paired home')
    const accepted = broker.respond('paired-home', call.callId, first)
    expect(accepted.complete).toBe(false)
    expect(broker.respond('paired-home', call.callId, first)).toEqual(accepted)
    let offset = accepted.offset
    while (offset < response.length) {
      const receipt = broker.respond(
        'paired-home',
        call.callId,
        remoteKnowledgeChunk(response, offset)
      )
      offset = receipt.offset
    }
    expect(await pending).toEqual(result)
    expect(broker.list('paired-home')).toEqual([])
  } finally {
    broker.dispose()
  }
})

it('withholds queued data after authority revocation and removes aborted calls without delivering a response', async () => {
  const broker = new KnowledgeRemoteCalls(() => {})
  const controller = new AbortController()
  let authorized = true
  const pending = broker.submit(
    { operation: 'query', input: { operation: 'status' } },
    {
      ...context,
      signal: controller.signal,
      assertCurrent: () => {
        if (!authorized) {
          throw new Error('Fixture revoked')
        }
      }
    }
  )
  const rejected = expect(pending).rejects.toThrow('interrupted')
  const [call] = broker.list('paired-home')
  authorized = false
  expect(() => broker.read('paired-home', call.callId, 0)).toThrow('revoked')
  controller.abort()
  await rejected
  expect(broker.list('paired-home')).toEqual([])
  broker.dispose()
  expect(() => broker.submit({ operation: 'binding' }, context)).toThrow('stopped')
})

it('rejects the original queued call when asynchronous live-session verification fails during a transfer', async () => {
  const broker = new KnowledgeRemoteCalls(() => {})
  let release: () => void = () => {
    throw new Error('Verification gate missing')
  }
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const pending = broker.submit(
    { operation: 'query', input: { operation: 'status' } },
    {
      ...context,
      revalidate: async () => {
        await gate
        throw new Error('Session lease released')
      }
    }
  )
  const rejected = expect(pending).rejects.toThrow('lease released')
  const [call] = broker.list('paired-home')
  const verifying = broker.revalidate('paired-home', call.callId)
  release()
  await expect(verifying).rejects.toThrow('lease released')
  await rejected
  expect(broker.list('paired-home')).toEqual([])
  expect(() => broker.read('paired-home', call.callId, 0)).toThrow('not found')
  broker.dispose()
})

it('lets only the captured home reject a partially transferred reply and cannot resurrect its buffered data', async () => {
  const broker = new KnowledgeRemoteCalls(() => {})
  try {
    const pending = broker.submit({ operation: 'query', input: { operation: 'status' } }, context)
    const rejected = expect(pending).rejects.toThrow('Storage grant revoked')
    const [call] = broker.list('paired-home')
    const bytes = remoteKnowledgeBytes({ ok: true, value: 'PRIVATE_BUFFER_SENTINEL'.repeat(20000) })
    expect(broker.status('paired-home', call.callId)).toEqual({ offset: 0 })
    expect(() => broker.status('other-home', call.callId)).toThrow('paired home')
    const first = broker.respond('paired-home', call.callId, remoteKnowledgeChunk(bytes, 0))
    expect(broker.status('paired-home', call.callId)).toEqual({ offset: 131072 })
    expect(first.complete).toBe(false)
    expect(() => broker.reject('other-home', call.callId, 'Storage grant revoked')).toThrow(
      'paired home'
    )
    expect(broker.list('paired-home')).toHaveLength(1)
    expect(broker.reject('paired-home', call.callId, 'Storage grant revoked')).toEqual({
      rejected: true
    })
    await rejected
    expect(broker.list('paired-home')).toEqual([])
    expect(() => broker.status('paired-home', call.callId)).toThrow('paired home')
    expect(() =>
      broker.respond('paired-home', call.callId, remoteKnowledgeChunk(bytes, first.offset))
    ).toThrow('paired home')
  } finally {
    broker.dispose()
  }
})
