import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'

const fault = vi.hoisted(
  (): { hold: boolean; held: Promise<void>; failNext: boolean; writes: string[] } => ({
    hold: false,
    held: Promise.resolve(),
    failNext: false,
    writes: []
  })
)

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return {
    ...fs,
    appendFile: async (...args: Parameters<typeof fs.appendFile>) => {
      const text = Buffer.isBuffer(args[1]) ? args[1].toString('utf8') : String(args[1])
      if (fault.hold) {
        fault.hold = false
        await fault.held
      }
      if (fault.failNext) {
        fault.failNext = false
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      }
      fault.writes.push(text)
      return fs.appendFile(...args)
    }
  }
})

import { AgentSessionAttachmentStore } from './agent-session-attachment-store'
import { uploadBufferWith } from '../../ipc/agent-attachments/agent-session-attachment-upload'
import type { AgentSessionAttachmentCall } from '../../ipc/agent-attachments/agent-session-attachment-upload'

const roots: string[] = []
afterEach(async () => {
  Object.assign(fault, { hold: false, held: Promise.resolve(), failNext: false, writes: [] })
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

async function createStore(byteLength: number) {
  const root = await mkdtemp(join(tmpdir(), 'orca-attachment-pipeline-'))
  roots.push(root)
  const store = new AgentSessionAttachmentStore(join(root, 'attachments'), {
    hasSession: () => true
  })
  const { uploadId } = await store.stageUpload({ callerKey: 'c1', name: 'a.txt', byteLength })
  return { store, uploadId }
}

function holdFirstAppend(): () => void {
  let release = () => {}
  fault.held = new Promise<void>((resolve) => {
    release = resolve
  })
  fault.hold = true
  return release
}

describe('AgentSessionAttachmentStore pipelined appends', () => {
  it('writes queued chunks in offset order, enforces the 8-chunk queue bound, and rejects out-of-order offsets', async () => {
    const { store, uploadId } = await createStore(9)
    const release = holdFirstAppend()
    const appends = Array.from({ length: 8 }, (_, index) =>
      store.appendChunk({
        callerKey: 'c1',
        uploadId,
        offset: index,
        contentBase64: Buffer.from(String(index)).toString('base64')
      })
    )
    // 9th concurrent chunk exceeds MAX_QUEUED_APPEND_CHUNKS (8).
    await expect(
      store.appendChunk({
        callerKey: 'c1',
        uploadId,
        offset: 8,
        contentBase64: Buffer.from('8').toString('base64')
      })
    ).rejects.toThrow('Too many attachment chunks are queued')

    release()
    const results = await Promise.all(appends)
    expect(results.map((r) => r.receivedBytes)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    await expect(
      store.appendChunk({
        callerKey: 'c1',
        uploadId,
        offset: 7,
        contentBase64: Buffer.from('x').toString('base64')
      })
    ).rejects.toThrow('Attachment chunk offset is out of order')

    await store.appendChunk({
      callerKey: 'c1',
      uploadId,
      offset: 8,
      contentBase64: Buffer.from('8').toString('base64')
    })
    const committed = await store.commitUpload({ callerKey: 'c1', uploadId })
    expect(await readFile(committed.path, 'utf8')).toBe('012345678')
  })

  it('skips trailing queued writes after a disk error or mid-queue abort without corrupting state', async () => {
    const { store, uploadId } = await createStore(4)
    const releaseErr = holdFirstAppend()
    fault.failNext = true
    const first = store.appendChunk({
      callerKey: 'c1',
      uploadId,
      offset: 0,
      contentBase64: Buffer.from('ab').toString('base64')
    })
    const second = store.appendChunk({
      callerKey: 'c1',
      uploadId,
      offset: 2,
      contentBase64: Buffer.from('cd').toString('base64')
    })
    releaseErr()
    await expect(first).rejects.toThrow('disk full')
    await expect(second).rejects.toThrow('Attachment chunk offset is out of order')
    expect(fault.writes).toEqual([])

    // Aborting while a chunk is blocked skips queued writes and rejects all pending chunks as gone.
    const releaseAbort = holdFirstAppend()
    const active = store.appendChunk({
      callerKey: 'c1',
      uploadId,
      offset: 0,
      contentBase64: Buffer.from('ab').toString('base64')
    })
    const queued = store.appendChunk({
      callerKey: 'c1',
      uploadId,
      offset: 2,
      contentBase64: Buffer.from('cd').toString('base64')
    })
    await store.abortUpload({ callerKey: 'c1', uploadId })
    releaseAbort()
    await expect(active).rejects.toThrow('Attachment upload was not found')
    await expect(queued).rejects.toThrow('Attachment upload was not found')
    expect(fault.writes).toEqual(['ab'])
    expect(store.isUploadInFlight(uploadId)).toBe(false)
  })

  it('bounds older-server uploadAppend concurrency and releases slots after a refusal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-attachment-pacer-'))
    roots.push(root)
    const store = new AgentSessionAttachmentStore(join(root, 'attachments'), {
      hasSession: () => true
    })
    let failSecondAppend = true
    const makeCall = () => {
      let activeAppends = 0
      let maxConcurrentAppends = 0
      const call: AgentSessionAttachmentCall = async (method, params, options) => {
        if (!params || typeof params !== 'object') {
          throw new Error(`Missing params for ${method}`)
        }
        if (
          method === 'agentSessionAttachment.uploadStart' &&
          'sessionId' in params &&
          'name' in params
        ) {
          return store.startUpload({ callerKey: 'c1', ...params })
        }
        if (method === 'agentSessionAttachment.uploadAppend' && 'offset' in params) {
          options?.onDispatched?.()
          activeAppends += 1
          maxConcurrentAppends = Math.max(maxConcurrentAppends, activeAppends)
          try {
            if (failSecondAppend && params.offset > 0) {
              failSecondAppend = false
              throw new Error('Server refused chunk')
            }
            return await store.appendChunk({ callerKey: 'c1', ...params })
          } finally {
            activeAppends -= 1
          }
        }
        if (method === 'agentSessionAttachment.uploadCommit' && 'uploadId' in params) {
          return store.commitUpload({ callerKey: 'c1', uploadId: params.uploadId })
        }
        if ('uploadId' in params) {
          return store.abortUpload({ callerKey: 'c1', uploadId: params.uploadId })
        }
        throw new Error(`Unexpected ${method}`)
      }
      return { call, max: () => maxConcurrentAppends }
    }

    const payload = Buffer.alloc(2 * 1024 * 1024, 0x61)
    await expect(
      uploadBufferWith(makeCall().call, 's1', 'fail.bin', payload, {
        environmentId: 'env-older',
        pipelinedChunks: true
      })
    ).rejects.toThrow('Server refused chunk')

    // Non-pipelined older server never sees more than 1 append at a time.
    const singleCall = makeCall()
    const single = await uploadBufferWith(singleCall.call, 's1', 'old.bin', payload, {
      environmentId: 'env-older',
      pipelinedChunks: false
    })
    expect(singleCall.max()).toBe(1)
    expect((await readFile(single.path)).byteLength).toBe(payload.byteLength)

    // Pipelined older server never sees more than 4 appends at a time per file.
    const pipelinedCall = makeCall()
    const pipelined = await uploadBufferWith(pipelinedCall.call, 's1', 'pipe.bin', payload, {
      environmentId: 'env-older',
      pipelinedChunks: true
    })
    expect(pipelinedCall.max()).toBeLessThanOrEqual(4)
    expect((await readFile(pipelined.path)).byteLength).toBe(payload.byteLength)
  })
})
