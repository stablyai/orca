import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'

const gate = vi.hoisted(() => ({
  holdPrefix: '',
  held: Promise.resolve(),
  appendCalls: 0
}))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return {
    ...fs,
    appendFile: async (...args: Parameters<typeof fs.appendFile>) => {
      if (gate.holdPrefix && String(args[0]).startsWith(gate.holdPrefix)) {
        gate.appendCalls += 1
        await gate.held
      }
      return fs.appendFile(...args)
    }
  }
})

import { AgentSessionAttachmentStore } from './agent-session-attachment-store'

const roots: string[] = []
afterEach(async () => {
  Object.assign(gate, { holdPrefix: '', held: Promise.resolve(), appendCalls: 0 })
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  )

async function createStore() {
  const parent = await mkdtemp(join(tmpdir(), 'orca-attachment-pipeline-'))
  roots.push(parent)
  const root = join(parent, 'attachments')
  const store = new AgentSessionAttachmentStore(root, { hasSession: () => true })
  return { root, store }
}

function holdAppends(prefix: string): () => void {
  let release = () => {}
  gate.held = new Promise<void>((resolve) => {
    release = resolve
  })
  gate.holdPrefix = prefix
  return release
}

describe('AgentSessionAttachmentStore pipelined appends', () => {
  it('accepts concurrent sequential appendChunk calls and commits bytes in offset order', async () => {
    const { root, store } = await createStore()
    const chunks = ['aaaa', 'bbbb', 'cccc', 'dddd']
    const { uploadId } = await store.stageUpload({
      callerKey: 'desktop',
      name: 'photo.png',
      byteLength: 16
    })
    const release = holdAppends(join(root, uploadId))
    const pending = chunks.map((chunk, index) =>
      store.appendChunk({
        callerKey: 'desktop',
        uploadId,
        offset: index * 4,
        contentBase64: Buffer.from(chunk).toString('base64')
      })
    )
    release()
    const results = await Promise.all(pending)
    expect(results).toEqual([
      { receivedBytes: 4 },
      { receivedBytes: 8 },
      { receivedBytes: 12 },
      { receivedBytes: 16 }
    ])
    const committed = await store.commitUpload({ callerKey: 'desktop', uploadId })
    expect(committed.byteLength).toBe(16)
    expect(await readFile(committed.path, 'utf8')).toBe('aaaabbbbccccdddd')
  })

  it('rejects a 9th concurrent queued chunk over the per-upload pipeline bound', async () => {
    const { root, store } = await createStore()
    const { uploadId } = await store.stageUpload({
      callerKey: 'desktop',
      name: 'bounded.bin',
      byteLength: 9
    })
    const release = holdAppends(join(root, uploadId))
    const queued = Array.from({ length: 8 }, (_, index) =>
      store.appendChunk({
        callerKey: 'desktop',
        uploadId,
        offset: index,
        contentBase64: Buffer.from('x').toString('base64')
      })
    )
    await expect(
      store.appendChunk({
        callerKey: 'desktop',
        uploadId,
        offset: 8,
        contentBase64: Buffer.from('x').toString('base64')
      })
    ).rejects.toThrow('Attachment chunk is already being written')
    release()
    await Promise.all(queued)
    await store.abortUpload({ callerKey: 'desktop', uploadId })
  })

  it('rejects queued chunks and removes the upload folder when aborted mid-pipeline', async () => {
    const { root, store } = await createStore()
    const { uploadId } = await store.stageUpload({
      callerKey: 'desktop',
      name: 'aborted.bin',
      byteLength: 8
    })
    const release = holdAppends(join(root, uploadId))
    const first = store.appendChunk({
      callerKey: 'desktop',
      uploadId,
      offset: 0,
      contentBase64: Buffer.from('aaaa').toString('base64')
    })
    const second = store.appendChunk({
      callerKey: 'desktop',
      uploadId,
      offset: 4,
      contentBase64: Buffer.from('bbbb').toString('base64')
    })
    await expect.poll(() => gate.appendCalls).toBe(1)
    await store.abortUpload({ callerKey: 'desktop', uploadId })
    release()
    await expect(first).rejects.toThrow('Attachment upload was not found')
    await expect(second).rejects.toThrow('Attachment upload was not found')
    expect(gate.appendCalls).toBe(1)
    expect(store.isUploadInFlight(uploadId)).toBe(false)
    expect(await exists(join(root, uploadId))).toBe(false)
  })
})
