import type * as FileSystem from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fitAgentImagePath, fitAgentMessageImages } from './agent-image-fit-client'
import { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'
import { sweepAgentSessionAttachments } from '../agent-session-attachments/agent-session-attachment-sweep'
import { PNG } from 'pngjs'
import * as boundedRead from '../../../shared/file-content/node-bounded-file-reader'

const worker = vi.hoisted(() => ({ decode: vi.fn<() => Uint8Array | null>() }))
const lookup = vi.hoisted(() => ({
  fitted: vi.fn<(path: string) => Promise<unknown>>(),
  rename: vi.fn<(from: string, to: string) => Promise<unknown>>()
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FileSystem>()
  const lstat = async (...args: Parameters<typeof fs.lstat>) => {
    const path = String(args[0])
    if (path.includes('/fitted-') || path.includes('\\fitted-')) {
      await lookup.fitted(path)
    }
    return fs.lstat(...args)
  }
  const rename = async (...args: Parameters<typeof fs.rename>) => {
    await lookup.rename(String(args[0]), String(args[1]))
    return fs.rename(...args)
  }
  return { ...fs, lstat, rename }
})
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
  lookup.fitted.mockReset()
  lookup.rename.mockReset()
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

it.each([100, 1000])(
  'bounds fitted-file lookups for %i warm retries across chats',
  async (count) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-warm-image-lookup-'))
    roots.push(root)
    const store = new AgentSessionAttachmentStore(join(root, 'agent-session-attachments'), {
      hasSession: () => true
    })
    setAgentSessionAttachmentStore(store)
    const source = await store.storeFile(
      'shot.png',
      PNG.sync.write(new PNG({ width: 8001, height: 1 }))
    )
    worker.decode.mockReturnValue(new Uint8Array([1, 2, 3]))
    const copy = await fitAgentImagePath(source)
    expect(copy).not.toBe(source)
    const slow = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    lookup.fitted.mockImplementation(() => {
      if (lookup.fitted.mock.calls.length === 4) {
        started.resolve()
      }
      return slow.promise
    })
    const held = Array.from({ length: 4 }, () => fitAgentImagePath(source))
    try {
      await started.promise
      const others = await Promise.all(
        Array.from({ length: count }, () => fitAgentImagePath(source))
      )
      expect(others.every((path) => path === source)).toBe(true)
      expect(lookup.fitted).toHaveBeenCalledTimes(4)
    } finally {
      slow.resolve()
      await expect(Promise.all(held)).resolves.toEqual([copy, copy, copy, copy])
    }
  }
)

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
  'preserves animated sources with header-only work across %i handovers',
  async (count) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-animated-image-source-'))
    roots.push(root)
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(join(root, 'agent-session-attachments'), {
        hasSession: () => true
      })
    )
    const gif = join(root, 'motion.gif')
    const webp = join(root, 'motion.webp')
    const apng = join(root, 'motion.png')
    await writeFile(gif, 'GIF89a')
    await truncate(gif, 4 * 1024 * 1024)
    const header = Buffer.from(
      '524946460000000057454250565038580a00000002000000000000000000',
      'hex'
    )
    await writeFile(webp, header)
    await truncate(webp, 4 * 1024 * 1024)
    const animation = Buffer.alloc(96 * 1024 + 64)
    const png = PNG.sync.write(new PNG({ width: 4, height: 4 }))
    png.copy(animation, 0, 0, 33)
    animation.writeUInt32BE(96 * 1024, 33)
    animation.write('tEXt', 37)
    animation.writeUInt32BE(8, 96 * 1024 + 45)
    animation.write('acTL', 96 * 1024 + 49)
    await writeFile(apng, animation)
    await truncate(apng, 4 * 1024 * 1024)
    const read = vi.spyOn(boundedRead, 'readNodeFileWithinLimit')
    for (let index = 0; index < count; index++) {
      await expect(fitAgentImagePath(gif)).resolves.toBe(gif)
      await expect(fitAgentImagePath(webp)).resolves.toBe(webp)
      await expect(fitAgentImagePath(apng)).resolves.toBe(apng)
    }
    expect(read.mock.calls.map(([path, maxBytes]) => [path, maxBytes])).toEqual(
      Array.from({ length: count }, () => [
        [webp, 65536],
        [apng, 65536]
      ]).flat()
    )
    expect(worker.decode).not.toHaveBeenCalled()
  }
)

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

it('reuses a browser-fitted copy whose upload commit is still renaming when Send arrives', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-image-commit-race-'))
  roots.push(root)
  const store = new AgentSessionAttachmentStore(join(root, 'agent-session-attachments'), {
    hasSession: () => true
  })
  setAgentSessionAttachmentStore(store)
  const source = join(root, 'shot.png')
  const original = PNG.sync.write(new PNG({ width: 8001, height: 1 }))
  await writeFile(source, original)
  const sha256 = createHash('sha256').update(original).digest('hex')
  const fittedBytes = PNG.sync.write(new PNG({ width: 100, height: 100 }))
  const { uploadId } = await store.startUpload({
    callerKey: 'renderer-1',
    sessionId: 'race-chat',
    name: 'fitted.png',
    byteLength: fittedBytes.byteLength,
    preparedFor: { path: source, sha256 }
  })
  await store.appendChunk({
    callerKey: 'renderer-1',
    uploadId,
    offset: 0,
    contentBase64: fittedBytes.toString('base64')
  })
  const renameStarted = Promise.withResolvers<void>()
  const releaseRename = Promise.withResolvers<void>()
  lookup.rename.mockImplementationOnce(async () => {
    renameStarted.resolve()
    await releaseRename.promise
  })
  const committing = store.commitUpload({ callerKey: 'renderer-1', uploadId })
  await renameStarted.promise
  const sending = fitAgentMessageImages(
    { kind: 'message', role: 'user', blocks: [{ type: 'image-ref', path: source }] },
    { sessionId: 'race-chat' }
  )
  releaseRename.resolve()
  const committed = await committing
  const prepared = await sending
  expect(prepared.blocks).toEqual([{ type: 'image-ref', path: committed.path }])
  expect(worker.decode).not.toHaveBeenCalled()
})
