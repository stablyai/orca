import { mkdtemp, readFile, readdir, rm, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fitAgentImagePath } from './agent-image-fit-client'
import { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'
import { sweepAgentSessionAttachments } from '../agent-session-attachments/agent-session-attachment-sweep'
import { PNG } from 'pngjs'
import * as boundedRead from '../../../shared/file-content/node-bounded-file-reader'

const worker = vi.hoisted(() => ({ decode: vi.fn<() => Uint8Array | null>() }))
vi.mock('../../worker-threads/worker-thread-request-queue', () => ({
  WorkerThreadRequestQueue: class {
    canAccept() {
      return true
    }
    async retired() {}
    async dispatch(build: (id: number) => { id: number }) {
      return { id: build(1).id, ok: true, bytes: worker.decode() }
    }
  }
}))

const roots: string[] = []
afterEach(async () => {
  setAgentSessionAttachmentStore(null)
  worker.decode.mockReset()
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

it('passes a readable original through when the prepared copy cannot be written', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-image-publication-refusal-'))
  roots.push(root)
  const storeRoot = join(root, 'blocked-store')
  await writeFile(storeRoot, 'a file prevents using this path as a store')
  setAgentSessionAttachmentStore(
    new AgentSessionAttachmentStore(storeRoot, {
      hasSession: () => true
    })
  )
  const source = join(root, 'shot.png')
  const original = PNG.sync.write(new PNG({ width: 8001, height: 1 }))
  await writeFile(source, original)
  worker.decode.mockReturnValue(new Uint8Array([1, 2, 3]))

  await expect(fitAgentImagePath(source)).resolves.toBe(source)
  expect(await readFile(source)).toEqual(original)
})

it.each([10, 100])('keeps one external copy across %i retry preparations', async (count) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-image-retention-'))
  roots.push(root)
  const store = new AgentSessionAttachmentStore(join(root, 'agent-session-attachments'), {
    hasSession: () => true
  })
  setAgentSessionAttachmentStore(store)
  const source = join(root, 'shot.png')
  const original = PNG.sync.write(new PNG({ width: 8001, height: 1 }))
  await writeFile(source, original)
  worker.decode.mockReturnValue(new Uint8Array([1, 2, 3]))

  const copy = await fitAgentImagePath(source)
  for (let index = 1; index < count; index++) {
    expect(await fitAgentImagePath(source)).toBe(copy)
  }
  expect(copy).not.toBe(source)
  expect(worker.decode).toHaveBeenCalledTimes(1)
  expect(await readdir(store.rootDir)).toHaveLength(1)
  expect(await readdir(dirname(copy))).toHaveLength(1)
  expect(await readFile(source)).toEqual(original)

  const old = new Date(0)
  await utimes(dirname(copy), old, old)
  await sweepAgentSessionAttachments(store, {
    listBeingSwept: () => [],
    markForSweep: () => true,
    finishSweep: () => {},
    pruneClaims: () => {}
  })
  expect(await readdir(store.rootDir)).toEqual([])
  await expect(fitAgentImagePath(source)).resolves.toBe(copy)
  expect(worker.decode).toHaveBeenCalledTimes(2)
  expect(await readFile(copy)).toEqual(Buffer.from([1, 2, 3]))
})

it.each([10, 100])('reads no original bytes across %i warm store-owned retries', async (count) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-owned-image-retries-'))
  roots.push(root)
  const store = new AgentSessionAttachmentStore(join(root, 'agent-session-attachments'), {
    hasSession: () => true
  })
  setAgentSessionAttachmentStore(store)
  const image = PNG.sync.write(new PNG({ width: 8001, height: 1 }))
  const source = await store.storeFile('shot.png', Buffer.concat([image, Buffer.from('a')]))
  const timestamp = new Date('2026-01-01T00:00:00Z')
  await utimes(source, timestamp, timestamp)
  worker.decode.mockReturnValue(new Uint8Array([1, 2, 3]))
  const read = vi.spyOn(boundedRead, 'readNodeFileWithinLimit')
  const copy = await fitAgentImagePath(source)
  expect(copy).not.toBe(source)
  expect(read).toHaveBeenCalledTimes(2)
  read.mockClear()
  for (let index = 0; index < count; index++) {
    await expect(fitAgentImagePath(source)).resolves.toBe(copy)
  }
  expect(read).not.toHaveBeenCalled()
  expect(worker.decode).toHaveBeenCalledTimes(1)

  await writeFile(source, Buffer.concat([image, Buffer.from('b')]))
  await utimes(source, timestamp, timestamp)
  const changed = await fitAgentImagePath(source)
  expect(changed).not.toBe(source)
  expect(changed).not.toBe(copy)
  expect(read).toHaveBeenCalledTimes(2)
  expect(worker.decode).toHaveBeenCalledTimes(2)
})

it.each([10, 100])('never reads an oversized ACP source in %i handovers', async (count) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-acp-image-source-limit-'))
  roots.push(root)
  setAgentSessionAttachmentStore(
    new AgentSessionAttachmentStore(join(root, 'agent-session-attachments'), {
      hasSession: () => true
    })
  )
  const source = join(root, 'over-cap.png')
  await writeFile(source, '')
  await truncate(source, 21 * 1024 * 1024)
  const read = vi.spyOn(boundedRead, 'readNodeFileWithinLimit')
  for (let index = 0; index < count; index++) {
    await expect(
      fitAgentImagePath(source, undefined, undefined, undefined, undefined, 20 * 1024 * 1024)
    ).resolves.toBe(source)
  }
  expect(read).not.toHaveBeenCalled()
})

it.each([10, 100])(
  'reclaims %i distinct copies without publishing draft invalidations',
  async (count) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-image-retention-distinct-'))
    roots.push(root)
    const store = new AgentSessionAttachmentStore(join(root, 'agent-session-attachments'), {
      hasSession: () => true
    })
    setAgentSessionAttachmentStore(store)
    worker.decode.mockReturnValue(new Uint8Array([1, 2, 3]))
    const source = join(root, 'shot.png')
    const png = PNG.sync.write(new PNG({ width: 8001, height: 1 }))
    for (let index = 0; index < count; index++) {
      const original = Buffer.concat([png, Buffer.from(String(index))])
      await writeFile(source, original)
      let release: (() => void) | undefined
      const copy = await fitAgentImagePath(source, undefined, undefined, undefined, (hold) => {
        release = hold
      })
      expect(copy).not.toBe(source)
      expect(release).toBeDefined()
      release?.()
      const old = new Date(0)
      await utimes(dirname(copy), old, old)
    }

    expect(await readdir(store.rootDir)).toHaveLength(count)
    const markForSweep = vi.fn(() => true)
    const onUploadRemoved = vi.fn()
    await sweepAgentSessionAttachments(store, {
      listBeingSwept: () => [],
      markForSweep,
      finishSweep: () => {},
      pruneClaims: () => {},
      onUploadRemoved
    })
    expect(await readdir(store.rootDir)).toEqual([])
    expect(await readFile(source)).toEqual(Buffer.concat([png, Buffer.from(String(count - 1))]))
    expect(markForSweep).not.toHaveBeenCalled()
    expect(onUploadRemoved).not.toHaveBeenCalled()
  }
)
