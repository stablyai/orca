// An abort that lands mid-I/O takes effect once that I/O settles: until then the upload keeps its
// slot and its folder stays protected; afterwards nothing brings it back.
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import type * as Crypto from 'node:crypto'
const fault = vi.hoisted(() => ({ uuid: '', hold: '', held: Promise.resolve(), reached: () => {} }))
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof Crypto>()
  return {
    ...crypto,
    randomUUID: () => {
      const next = fault.uuid
      fault.uuid = ''
      return next || crypto.randomUUID()
    }
  }
})
// Slow I/O the test releases, so an abort can land in the middle of it.
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  const held =
    <A extends unknown[], R>(io: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (fault.hold && String(args[0]).startsWith(fault.hold)) {
        fault.reached()
        await fault.held
      }
      return io(...args)
    }
  return {
    ...fs,
    mkdir: held(fs.mkdir),
    appendFile: held(fs.appendFile),
    rename: held(fs.rename)
  }
})
import { RuntimeSubscriptionRegistry } from '../../runtime/client/runtime-subscription-registry'
import { AGENT_SESSION_ATTACHMENT_PART_FILE } from './agent-session-attachment-references'
import { AgentSessionAttachmentStore } from './agent-session-attachment-store'
import { sweepAgentSessionAttachments } from './agent-session-attachment-sweep'

const TAKEN = '7c6b5a49-3827-4615-a4b3-c2d1e0f9a8b7'
const DAY_MS = 24 * 60 * 60 * 1000
const roots: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  Object.assign(fault, { uuid: '', hold: '', held: Promise.resolve() })
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  )

function hold(path: string, reached: () => void = () => {}): () => void {
  fault.reached = reached
  let release = () => {}
  fault.held = new Promise<void>((resolve) => (release = resolve))
  fault.hold = path
  return () => {
    fault.hold = ''
    release()
  }
}

async function storeIn() {
  const parent = await mkdtemp(join(tmpdir(), 'orca-attachment-abort-'))
  roots.push(parent)
  const root = join(parent, 'attachments')
  const store = new AgentSessionAttachmentStore(root, { hasSession: () => true })
  const caller = { callerKey: 'phone' }
  const stage = (name: string) => store.stageUpload({ ...caller, name, byteLength: 4 })
  const abort = (uploadId: string) => store.abortUpload({ ...caller, uploadId })
  return { root, store, stage, abort }
}

const NOT_FOUND = 'Attachment upload was not found'

it('ends an upload aborted mid-admission once it settles, holding its slot till then', async () => {
  const { root, store, stage, abort } = await storeIn()
  fault.uuid = TAKEN
  const release = hold(join(root, TAKEN))
  const admitting = stage('a.png')
  await expect(abort(TAKEN)).resolves.toEqual({ aborted: true })
  expect(store.isUploadInFlight(TAKEN)).toBe(true)
  await Promise.all(Array.from({ length: 7 }, () => stage('b.png')))
  await expect(stage('c.png')).rejects.toThrow('Too many attachment uploads are in progress')
  release()
  await expect(admitting).rejects.toThrow(NOT_FOUND)
  expect(store.isUploadInFlight(TAKEN)).toBe(false)
  expect(await exists(join(root, TAKEN))).toBe(false)
  await stage('d.png')
})

it('undoes an upload aborted mid-append once it settles, and never revives it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const { root, store, stage, abort } = await storeIn()
  const { uploadId } = await stage('a.png')
  const theirs = join(root, uploadId, 'theirs.png')
  await writeFile(theirs, 'theirs')
  const part = join(root, uploadId, AGENT_SESSION_ATTACHMENT_PART_FILE)
  const append = (offset: number) =>
    store.appendChunk({ callerKey: 'phone', uploadId, offset, contentBase64: 'bWk=' })
  const release = hold(part)
  const appending = append(0)
  await expect(abort(uploadId)).resolves.toEqual({ aborted: true })
  // Neither expiry nor a second abort removes what the live append may still write.
  await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
  await expect(abort(uploadId)).resolves.toEqual({ aborted: true })
  expect(store.isUploadInFlight(uploadId)).toBe(true)
  expect(await exists(part)).toBe(true)
  release()
  await expect(appending).rejects.toThrow(NOT_FOUND)
  expect(store.isUploadInFlight(uploadId)).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
  expect(await exists(part)).toBe(false)
  expect(await readFile(theirs, 'utf8')).toBe('theirs')
  await expect(append(2)).rejects.toThrow(NOT_FOUND)
  await expect(store.commitUpload({ callerKey: 'phone', uploadId })).rejects.toThrow(NOT_FOUND)
})

it('retires queued writes on disconnect but lets an accepted commit finish', async () => {
  const { store, stage, root } = await storeIn()
  const { uploadId } = await stage('a.png')
  const sibling = await stage('b.png')
  const connections = new RuntimeSubscriptionRegistry()
  const part = join(root, uploadId, AGENT_SESSION_ATTACHMENT_PART_FILE)
  const release = hold(part)
  const chunk = { callerKey: 'phone', uploadId, contentBase64: 'bWk=' }
  await store.appendChunk(
    { callerKey: 'phone', ...sibling, offset: 0, contentBase64: 'bWluZQ==' },
    (abort) => connections.registerOwned(sibling.uploadId, abort, 'socket-b').releaseIfCurrent
  )
  const first = store.appendChunk(
    { ...chunk, offset: 0 },
    (abort) => connections.registerOwned(uploadId, abort, 'socket-a').releaseIfCurrent
  )
  const last = store.appendChunk({ ...chunk, offset: 2 })
  connections.cleanupForConnection('socket-a')
  expect(store.isUploadInFlight(uploadId)).toBe(true)
  release()
  const writes = await Promise.allSettled([first, last])
  expect(writes.map((write) => write.status)).toEqual(['rejected', 'rejected'])
  expect(await exists(part)).toBe(false)
  expect(store.isUploadInFlight(uploadId)).toBe(false)
  expect(store.isUploadInFlight(sibling.uploadId)).toBe(true)
  const renaming = Promise.withResolvers<void>()
  const finish = hold(
    join(root, sibling.uploadId, AGENT_SESSION_ATTACHMENT_PART_FILE),
    renaming.resolve
  )
  const commit = store.commitUpload({ callerKey: 'phone', ...sibling })
  await renaming.promise
  connections.cleanupForConnection('socket-b')
  finish()
  const { path } = await commit
  expect(await readFile(path, 'utf8')).toBe('mine')
  expect(store.isUploadInFlight(sibling.uploadId)).toBe(false)
})

it('keeps a file whose rename beat an abort unclaimed and protected until it settles', async () => {
  const { root, store, stage, abort } = await storeIn()
  const sweep = (now: number) =>
    sweepAgentSessionAttachments(
      store,
      {
        legacyCustodyKnown: () => true,
        endLegacyCustody: () => {},
        candidate: () => 'unclaimed',
        resume: () => 'unclaimed',
        listBeingSwept: () => [],
        finishSweep: () => {},
        pruneClaims: () => true
      },
      now
    )
  const { uploadId } = await stage('a.png')
  await store.appendChunk({ callerKey: 'phone', uploadId, offset: 0, contentBase64: 'bWluZQ==' })
  const part = join(root, uploadId, AGENT_SESSION_ATTACHMENT_PART_FILE)
  const release = hold(part)
  const committing = store.commitUpload({ callerKey: 'phone', uploadId })
  await abort(uploadId)
  // Long past the abandoned-part age, yet neither the abort nor the sweep touches the live rename.
  expect((await sweep(Date.now() + 8 * DAY_MS)).removed).toEqual([])
  expect(await exists(part)).toBe(true)
  release()
  await expect(committing).rejects.toThrow(NOT_FOUND)
  const committed = join(root, uploadId, 'a.png')
  expect(await readFile(committed, 'utf8')).toBe('mine')
  expect(store.isUploadInFlight(uploadId)).toBe(false)
  // The ordinary unclaimed rule then applies: kept through its grace, removed after it.
  expect((await sweep(Date.now())).removed).toEqual([])
  expect((await sweep(Date.now() + 8 * DAY_MS)).removed).toEqual([dirname(committed)])
})
