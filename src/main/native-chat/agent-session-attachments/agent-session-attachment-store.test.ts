// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import type * as Crypto from 'node:crypto'
const fault = vi.hoisted(() => ({
  unreadable: '',
  uuid: '',
  partial: '',
  hold: '',
  held: Promise.resolve()
}))
// The next upload id, so a test can name a folder that already exists.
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
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return {
    ...fs,
    readdir: async (...args: Parameters<typeof fs.readdir>) => {
      if (String(args[0]) === fault.unreadable) {
        throw Object.assign(new Error('listing failed'), { code: 'EIO' })
      }
      return fs.readdir(...args)
    },
    // The opened file takes some bytes, then fails as a full disk would.
    open: async (...args: Parameters<typeof fs.open>) => {
      const handle = await fs.open(...args)
      if (fault.partial && dirname(String(args[0])) === fault.partial) {
        Object.defineProperty(handle, 'writeFile', {
          value: async () => {
            await handle.write('partial')
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
          }
        })
      }
      return handle
    },
    // Slow I/O the test releases, so expiry can land in the middle of it.
    mkdir: async (...args: Parameters<typeof fs.mkdir>) => {
      if (fault.hold && String(args[0]) === fault.hold) {
        await fault.held
      }
      return fs.mkdir(...args)
    },
    appendFile: async (...args: Parameters<typeof fs.appendFile>) => {
      if (fault.hold && String(args[0]).startsWith(fault.hold)) {
        await fault.held
      }
      return fs.appendFile(...args)
    },
    rename: async (...args: Parameters<typeof fs.rename>) => {
      if (dirname(String(args[0])) === fault.unreadable) {
        throw Object.assign(new Error('rename failed'), { code: 'EIO' })
      }
      if (fault.hold && String(args[0]).startsWith(fault.hold)) {
        await fault.held
      }
      return fs.rename(...args)
    }
  }
})
import {
  AGENT_SESSION_ATTACHMENT_PART_FILE,
  agentSessionAttachmentStoreRoot
} from './agent-session-attachment-references'
import { openJournalDatabase } from '../agent-session-journal/database/journal-database'
import { journalDatabasePath } from '../agent-session-journal/database/journal-host-database'
import { JournalSqlDatabase } from '../agent-session-journal/database/journal-sql-database'
import {
  journalSqlWorkerPath,
  journalSqlReaderPath
} from '../agent-session-journal/journal-sql-worker-bundle.test-fixture'
import { structuredAgentSessionAttachmentSweepFacts } from '../../runtime/agent-session/installation/structured-agent-session-attachment-sweep'
import { AgentSessionAttachmentStore } from './agent-session-attachment-store'

const roots: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  Object.assign(fault, { unreadable: '', uuid: '', partial: '', hold: '', held: Promise.resolve() })
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps a legacy-claimed image when a write fails and its folder cannot be read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-attachment-store-'))
  roots.push(root)
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(root), {
    hasSession: () => true
  })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2025-04-02T12:00:00Z'))
  const bytes = Buffer.from('same image bytes')
  const kept = store.storeContent(bytes, '.png')
  await store.whenWritten(kept)
  const uploadDir = dirname(kept)
  const { db } = openJournalDatabase(journalDatabasePath(root))
  try {
    db.prepare('INSERT INTO agent_session_attachment_claims VALUES (?, ?, 1)').run(
      basename(uploadDir),
      'legacy-chat'
    )
  } finally {
    db.close()
  }
  const current = await JournalSqlDatabase.open(root, {
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: () => {}
  })
  try {
    const custody = structuredAgentSessionAttachmentSweepFacts(current)
    expect(await custody.legacyCustodyKnown()).toBe(true)
    expect(await custody.resume(basename(uploadDir))).toBe('protected')
    fault.unreadable = uploadDir
    const failed = store.storeContent(bytes, '.jpg')
    await store.whenWritten(failed)
    expect(await readFile(kept, 'utf8')).toBe('same image bytes')
    expect(await exists(failed)).toBe(false)
    fault.unreadable = ''
    expect(await readdir(uploadDir)).toEqual(['image.png'])
    await custody.endLegacyCustody(false)
  } finally {
    await current.close()
  }
})

const TAKEN = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a'
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  )

async function storeIn() {
  const parent = await mkdtemp(join(tmpdir(), 'orca-attachment-store-'))
  roots.push(parent)
  // Not created yet: the first upload or write makes it.
  const root = join(parent, 'attachments')
  const store = new AgentSessionAttachmentStore(root, { hasSession: () => true })
  const stage = (name: string) => store.stageUpload({ callerKey: 'phone', name, byteLength: 4 })
  return { root, store, stage }
}

it('never adopts or removes a folder that already has the new upload id', async () => {
  const { root, store, stage } = await storeIn()
  const other = join(root, TAKEN, 'other.png')
  await mkdir(dirname(other), { recursive: true })
  await writeFile(other, 'theirs')
  for (const start of [
    () => stage('shot.png'),
    () => store.storeFile('shot.png', Buffer.from('mine'))
  ]) {
    fault.uuid = TAKEN
    await expect(start()).rejects.toMatchObject({ code: 'EEXIST' })
    expect(store.isUploadInFlight(TAKEN)).toBe(false)
    expect(await readFile(other, 'utf8')).toBe('theirs')
  }
})

it('undoes only its own part file when a write, commit, abort or expiry ends an upload', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const { root, store, stage } = await storeIn()
  const ends = [
    (uploadId: string) => store.commitUpload({ callerKey: 'phone', uploadId }).catch(() => {}),
    (uploadId: string) => store.abortUpload({ callerKey: 'phone', uploadId }),
    async () => {
      await vi.advanceTimersByTimeAsync(TTL_PAST)
    }
  ]
  for (const end of ends) {
    const { uploadId } = await stage('a.png')
    const theirs = join(root, uploadId, 'theirs.png')
    await writeFile(theirs, 'theirs')
    await end(uploadId)
    vi.useRealTimers()
    const part = join(root, uploadId, AGENT_SESSION_ATTACHMENT_PART_FILE)
    await expect.poll(() => exists(part)).toBe(false)
    expect(await readFile(theirs, 'utf8')).toBe('theirs')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  }
  vi.useRealTimers()
  let folder = ''
  await expect(
    store.storeWith('b.png', async (partPath) => {
      folder = dirname(partPath)
      await writeFile(partPath, 'part')
      await writeFile(join(folder, 'theirs.png'), 'theirs')
      throw new Error('copy failed')
    })
  ).rejects.toThrow('copy failed')
  expect(await exists(join(folder, AGENT_SESSION_ATTACHMENT_PART_FILE))).toBe(false)
  expect(await readFile(join(folder, 'theirs.png'), 'utf8')).toBe('theirs')
})

it('still completes uploads and leaves nothing behind when one fails alone', async () => {
  const { root, store, stage } = await storeIn()
  const { uploadId } = await stage('a.png')
  await store.appendChunk({ callerKey: 'phone', uploadId, offset: 0, contentBase64: 'bWluZQ==' })
  const committed = await store.commitUpload({ callerKey: 'phone', uploadId })
  expect(await readFile(committed.path, 'utf8')).toBe('mine')
  expect(await readFile(await store.storeFile('b.png', Buffer.from('file')), 'utf8')).toBe('file')
  const failed = await stage('c.png')
  await store.abortUpload({ callerKey: 'phone', uploadId: failed.uploadId })
  expect(await exists(join(root, failed.uploadId))).toBe(false)
})

it('removes the partial file a failed content write left in a folder it made', async () => {
  const { store } = await storeIn()
  const path = store.storeContent(Buffer.from('partial bytes'), '.png')
  fault.partial = dirname(path)
  await store.whenWritten(path)
  expect(await readdir(dirname(path))).toEqual([])
})

const TTL_PAST = 6 * 60 * 1000
function hold(path: string): () => void {
  let release = () => {}
  fault.held = new Promise<void>((resolve) => (release = resolve))
  fault.hold = path
  return () => release()
}

it('never expires an upload while it is writing', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const { root, store, stage } = await storeIn()
  fault.uuid = TAKEN
  const releaseAdmission = hold(join(root, TAKEN))
  const admitting = stage('a.png')
  await vi.advanceTimersByTimeAsync(TTL_PAST)
  releaseAdmission()
  const { uploadId } = await admitting
  // A whole idle period from when admission finished, not from the re-arm during it.
  await vi.advanceTimersByTimeAsync(4.5 * 60 * 1000)
  expect(store.isUploadInFlight(uploadId)).toBe(true)
  const releaseAppend = hold(join(root, uploadId))
  const appending = store.appendChunk({
    callerKey: 'phone',
    uploadId,
    offset: 0,
    contentBase64: 'bWluZQ=='
  })
  await vi.advanceTimersByTimeAsync(TTL_PAST)
  releaseAppend()
  await appending
  const committed = await store.commitUpload({ callerKey: 'phone', uploadId })
  expect(await readFile(committed.path, 'utf8')).toBe('mine')
})

// A read-only part file can't be opened by a non-root writer, so it stays someone else's.
it.skipIf(process.getuid?.() === 0)(
  'keeps a part file a failed content write could not open',
  async () => {
    const { store } = await storeIn()
    const bytes = Buffer.from('locked part bytes')
    const path = store.storeContent(bytes, '.png')
    await store.whenWritten(path)
    await rm(path)
    const part = join(dirname(path), AGENT_SESSION_ATTACHMENT_PART_FILE)
    await writeFile(part, 'earlier')
    await chmod(part, 0o400)
    await store.whenWritten(store.storeContent(bytes, '.png'))
    expect(await readFile(part, 'utf8')).toBe('earlier')
    await chmod(part, 0o600)
  }
)

it('keeps the part and the committed file when expiry lands during a slow commit', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const { root, store, stage } = await storeIn()
  const { uploadId } = await stage('a.png')
  await store.appendChunk({ callerKey: 'phone', uploadId, offset: 0, contentBase64: 'bWluZQ==' })
  const theirs = join(root, uploadId, 'theirs.png')
  await writeFile(theirs, 'theirs')
  const part = join(root, uploadId, AGENT_SESSION_ATTACHMENT_PART_FILE)
  const release = hold(part)
  const committing = store.commitUpload({ callerKey: 'phone', uploadId })
  await vi.advanceTimersByTimeAsync(TTL_PAST)
  expect(store.isUploadInFlight(uploadId)).toBe(true)
  expect(await readFile(part, 'utf8')).toBe('mine')
  release()
  const committed = await committing
  expect(store.isUploadInFlight(uploadId)).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(TTL_PAST)
  expect(await readFile(committed.path, 'utf8')).toBe('mine')
  expect(await readFile(theirs, 'utf8')).toBe('theirs')
})

it('expires an incomplete upload one idle period after its last write, freeing its slot', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const { root, store, stage } = await storeIn()
  const { uploadId } = await stage('a.png')
  const theirs = join(root, uploadId, 'theirs.png')
  await writeFile(theirs, 'theirs')
  const release = hold(join(root, uploadId))
  const appending = store.appendChunk({
    callerKey: 'phone',
    uploadId,
    offset: 0,
    contentBase64: 'bWk='
  })
  await vi.advanceTimersByTimeAsync(TTL_PAST)
  release()
  await appending
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 1)
  expect(store.isUploadInFlight(uploadId)).toBe(true)
  await vi.advanceTimersByTimeAsync(1)
  expect(store.isUploadInFlight(uploadId)).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
  const part = join(root, uploadId, AGENT_SESSION_ATTACHMENT_PART_FILE)
  await expect.poll(() => exists(part)).toBe(false)
  expect(await readFile(theirs, 'utf8')).toBe('theirs')
  // All eight slots are free again.
  for (let index = 0; index < 8; index++) {
    await stage(`b${index}.png`)
  }
})

it('releaseStoredFile removes unclaimed files and preserves claimed or failed-lookup files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-attachment-release-'))
  roots.push(root)
  const storeRoot = agentSessionAttachmentStoreRoot(root)
  let lookupMode: 'unclaimed' | 'claimed' | 'error' = 'unclaimed'
  const store = new AgentSessionAttachmentStore(storeRoot, {
    hasSession: () => true,
    claimingSessions: async () => {
      if (lookupMode === 'error') {
        throw new Error('journal temporarily unavailable')
      }
      return lookupMode === 'claimed' ? ['session-1'] : []
    }
  })

  const unclaimed = await store.storeFile('unclaimed.txt', Buffer.from('drop me'))
  await store.releaseStoredFile(unclaimed)
  expect(await exists(unclaimed)).toBe(false)

  lookupMode = 'claimed'
  const claimed = await store.storeFile('claimed.txt', Buffer.from('keep claimed'))
  await store.releaseStoredFile(claimed)
  expect(await exists(claimed)).toBe(true)

  lookupMode = 'error'
  const errored = await store.storeFile('errored.txt', Buffer.from('keep on error'))
  await store.releaseStoredFile(errored)
  expect(await exists(errored)).toBe(true)
})
