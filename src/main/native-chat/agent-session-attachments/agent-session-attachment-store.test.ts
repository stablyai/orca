// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import Database from '../../sqlite/sync-database'
import { confirmMoveFiles } from '../agent-session-journal/forks/chat-move-install'
import {
  ensureAgentSessionAttachmentClaimTables,
  markUnclaimedUploadForSweep
} from './agent-session-attachment-claims'
import { createHash } from 'node:crypto'
import {
  collectMoveReferences,
  moveBody,
  movedUploadIds,
  moveText
} from '../agent-session-journal/forks/chat-move-paths'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../agent-session-journal/item-lifecycle/journal-payload-bounds'
import { BOT_SENT_FILES_FRAME_KIND } from '#shared/bots/connectors/bot-sent-files'
import { appendAssets, receiveAssets } from '../agent-session-journal/forks/chat-move-assets'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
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
} from '../agent-session-journal/sql-writer/journal-sql-worker-bundle.test-fixture'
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

it('keeps quoted upload paths intact across Windows, Linux and a Mac with spaces', () => {
  const id = '10000000-0000-0000-0000-000000000001'
  const linux = '/data/agent-session-attachments'
  const mac = '/Library/Application Support/agent-session-attachments'
  const win = 'C:\\User Files\\agent-session-attachments'
  const names = new Map([[id, ['one.png', 'two files.txt']]])
  const a = `@${linux}/${id}/one.png @"${linux}/${id}/two files.txt"`
  const b = `@"${mac}/${id}/one.png" @"${mac}/${id}/two files.txt"`
  const c = `@"${win}\\${id}\\one.png" @"${win}\\${id}\\two files.txt"`
  const onLinux = { root: linux, windows: false }
  const onMac = { root: mac, windows: false }
  const onWindows = { root: win, windows: true }
  expect(moveText(a, { ...onLinux, names }, onMac)).toBe(b)
  expect(moveText(b, { ...onMac, names }, onWindows)).toBe(c)
  expect(moveText(c.replaceAll('one.png', 'ONE.PNG'), { ...onWindows, names }, onLinux)).toBe(
    `@"${linux}/${id}/one.png" @"${linux}/${id}/two files.txt"`
  )
  const odd = { root: '/work\\home/agent-session-attachments', windows: false }
  expect(moveText(`${linux}/${id}/one.png`, { ...onLinux, names }, odd)).toBe(
    `${odd.root}/${id}/one.png`
  )
  const one = `${linux}/${id}/one.png`
  const beside = `![a](${one}) \`${one}\` see ${one}, or ${one}.`
  const there = `![a](<${mac}/${id}/one.png>) \`${mac}/${id}/one.png\` see "${mac}/${id}/one.png", or "${mac}/${id}/one.png".`
  expect(moveText(beside, { ...onLinux, names }, onMac)).toBe(there)
})

it("moves a sent file's card with its path, and keeps the names when longer paths don't fit", () => {
  const id = '10000000-0000-0000-0000-000000000001'
  const row = (root: string, count: number) => {
    const path = (i: number) => (root ? { path: `${root}/${id}/${i}.png` } : {})
    const files = Array.from({ length: count }, (_, i) => ({ name: `${i}.png`, ...path(i) }))
    const payload = boundPayload(JSON.stringify(files), PROVIDER_FRAME_PAYLOAD_LIMITS)
    const frame = { provider: 'orca' as const, kind: BOT_SENT_FILES_FRAME_KIND, payload }
    return { kind: 'status' as const, text: 'Sent', providerFrame: frame }
  }
  const from = '/a/agent-session-attachments'
  const to = `/${'long folder/'.repeat(8)}agent-session-attachments`
  for (const [count, there] of [
    [2, to],
    [150, '']
  ] as const) {
    const names = new Map([[id, Array.from({ length: count }, (_, i) => `${i}.png`)]])
    const refs = { uploads: new Set<string>(), visuals: new Set<string>() }
    const body = row(from, count)
    collectMoveReferences(from, body, refs)
    expect(refs.uploads).toEqual(new Set([id]))
    moveBody(body, { root: from, windows: false, names }, { root: to, windows: false })
    expect(body).toEqual(row(there, count))
  }
})

it('brings the visuals of narration along, never those a private thought names', () => {
  const visuals = (presentation?: 'narration') => {
    const refs = { uploads: new Set<string>(), visuals: new Set<string>() }
    const text = 'Here is the report.\n\n::orca-visual{file="report.html"}'
    const block = { type: 'text' as const, text, ...(presentation ? { presentation } : {}) }
    collectMoveReferences('/a', { kind: 'message', role: 'reasoning', blocks: [block] }, refs)
    return [...refs.visuals]
  }
  expect(visuals('narration')).toEqual(['report.html'])
  expect(visuals()).toEqual([])
})

it('puts a changed upload beside the one here and refuses one that escapes its folder', async () => {
  const state = await mkdtemp(join(tmpdir(), 'move-files-'))
  roots.push(state)
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(state), {
    hasSession: () => true
  })
  const path = await store.storeFile('image.png', Buffer.from('pixels'))
  const id = basename(dirname(path))
  const move = join(state, 'incoming')
  await writeFile(move, 'rows')
  const file = await appendAssets(state, 'source', move, 'move', 4, {
    uploads: new Set([id]),
    visuals: new Set()
  })
  await writeFile(path, 'theirs')
  const { files, paths } = await receiveAssets(state, 'target', move, { ...file, id })
  const arrived = files[0].path
  expect(await readFile(path, 'utf8')).toBe('theirs')
  expect(await readFile(arrived, 'utf8')).toBe('pixels')
  expect(
    moveText(path, paths, { root: store.rootDir, windows: process.platform === 'win32' })
  ).toBe(arrived)
  const db = new Database(':memory:')
  try {
    ensureAgentSessionAttachmentClaimTables(db)
    confirmMoveFiles(db, { assets: { files } }, 'target')
    const upload = basename(dirname(arrived))
    expect(markUnclaimedUploadForSweep(db, upload, 1)).toBe(false)
    db.exec('DELETE FROM agent_session_attachment_claims')
    expect(markUnclaimedUploadForSweep(db, upload, 1)).toBe(true)
    expect(() => confirmMoveFiles(db, { assets: { files } }, 'target')).toThrow('invalid_file')
  } finally {
    db.close()
  }
  // A bot's items and each of its chats find the same place for it, without asking one another.
  const ofBot = await receiveAssets(state, 'target', move, { ...file, id }, 'move-1')
  expect(ofBot.paths.ids).toEqual(movedUploadIds('move-1', [id]))
  expect(await readFile(ofBot.files[0].path, 'utf8')).toBe('pixels')
  // Changed here since: another of its chats shares it as it is, and holds it too.
  await writeFile(ofBot.files[0].path, 'changed here')
  const again = await receiveAssets(state, 'second', move, { ...file, id }, 'move-1')
  expect(again.files).toEqual([{ ...ofBot.files[0], size: 12 }])
  await rm(dirname(ofBot.files[0].path), { recursive: true })
  await rm(dirname(arrived), { recursive: true })
  const bytes = await readFile(move)
  bytes.write('../escape', bytes.lastIndexOf('image.png'))
  await writeFile(move, bytes)
  await expect(
    receiveAssets(state, 'target', move, {
      ...file,
      id,
      sha256: createHash('sha256').update(bytes).digest('hex')
    })
  ).rejects.toThrow('chat_move_invalid_file')
  expect(await readdir(store.rootDir)).toEqual([id])
})
