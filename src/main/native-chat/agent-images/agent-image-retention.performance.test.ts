import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fitAgentImagePath } from './agent-image-fit-client'
import { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'
import { sweepAgentSessionAttachments } from '../agent-session-attachments/agent-session-attachment-sweep'
import { PNG } from 'pngjs'

const worker = vi.hoisted(() => ({ decode: vi.fn<() => Uint8Array | null>() }))
vi.mock('../../worker-threads/worker-thread-request-queue', () => ({
  WorkerThreadRequestQueue: class {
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
