import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import type * as Fs from 'node:fs'
import { PNG } from 'pngjs'
import { fitAgentImagePath } from '../agent-images/agent-image-fit-client'
import { setAgentSessionAttachmentStore } from './agent-session-attachment-store-registry'

vi.mock('../../worker-threads/worker-thread-request-queue', () => ({
  WorkerThreadRequestQueue: class {
    canAccept() {
      return true
    }
    async retired() {}
    async dispatch(build: (id: number) => { id: number }) {
      return { id: build(1).id, ok: true, bytes: new Uint8Array([1, 2, 3]) }
    }
  }
}))

const fault = vi.hoisted(() => ({ path: '', sync: false }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return {
    ...fs,
    readdir: (...args: Parameters<typeof fs.readdir>) => {
      if (!fault.sync && String(args[0]) === fault.path) {
        throw Object.assign(new Error('listing failed'), { code: 'EIO' })
      }
      return fs.readdir(...args)
    }
  }
})
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof Fs>()
  return {
    ...fs,
    lstatSync: (...args: Parameters<typeof fs.lstatSync>) => {
      if (fault.sync && String(args[0]).startsWith(fault.path)) {
        throw Object.assign(new Error('probe failed'), { code: 'EACCES' })
      }
      return fs.lstatSync(...args)
    }
  }
})
import type Database from '../../sqlite/sync-database'
import type { JournalHostDatabase } from '../agent-session-journal/database/journal-host-database'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import {
  claimAgentSessionAttachmentsInTransaction,
  isAgentSessionAttachmentExpiredError,
  markUnclaimedUploadForSweep,
  listUploadsBeingSwept,
  finishUploadSweep,
  pruneAgentSessionAttachmentClaims
} from './agent-session-attachment-claims'
import { agentSessionAttachmentStoreRoot } from './agent-session-attachment-references'
import { AgentSessionAttachmentStore } from './agent-session-attachment-store'
import {
  sweepAgentSessionAttachments,
  UNCLAIMED_ATTACHMENT_MAX_AGE_MS,
  type AgentSessionAttachmentSweepFacts
} from './agent-session-attachment-sweep'

const NOW = Date.now()
const OLD = UNCLAIMED_ATTACHMENT_MAX_AGE_MS + 1
const SENT = '0b6f8a52-4a3e-4c4e-9a59-1d5d1f2b8c01'
const UNSENT = '7c2d9e10-3f4a-4b5c-8d6e-2f1a0b9c8d02'
const CARRIED = '3e1f0a9b-8c7d-4e6f-a5b4-c3d2e1f0a903'

let stateDirectory: string
let store: AgentSessionAttachmentStore
let journal: JournalHostDatabase
let db: Database.Database
let recorded: Set<string> | null

beforeEach(async () => {
  stateDirectory = await mkdtemp(join(tmpdir(), 'orca-attachment-sweep-'))
  store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(stateDirectory), {
    hasSession: () => true
  })
  journal = openTestJournalHostDatabase(stateDirectory)
  db = journal.db
  recorded = new Set(['session-1', 'session-2'])
})

afterEach(async () => {
  fault.path = ''
  fault.sync = false
  store.clearInFlightForTests()
  setAgentSessionAttachmentStore(null)
  await closeTestJournalHostDatabases()
  await rm(stateDirectory, { recursive: true, force: true })
})

it('keeps every ordinary upload slot available during optional fitting uploads', async () => {
  const original = { callerKey: 'client', sessionId: 'session-1', name: 'shot.png', byteLength: 1 }
  const copy = {
    ...original,
    preparedFor: { path: '/fixture/shot.png', sha256: 'a'.repeat(64) }
  }
  await store.startUpload(copy)
  await store.startUpload(copy)
  await expect(store.startUpload(copy)).rejects.toThrow('Too many attachment uploads')
  const uploads = await Promise.all(Array.from({ length: 8 }, () => store.startUpload(original)))
  await expect(store.startUpload(original)).rejects.toThrow('Too many attachment uploads')
  await store.abortUpload({ callerKey: original.callerKey, uploadId: uploads[0]!.uploadId })
  await expect(store.startUpload(original)).resolves.toHaveProperty('uploadId')
})

function facts(
  overrides: Partial<AgentSessionAttachmentSweepFacts> = {}
): AgentSessionAttachmentSweepFacts {
  return {
    listBeingSwept: () => listUploadsBeingSwept(db),
    markForSweep: (uploadId, now) =>
      journal.writeAutocommit((connection) =>
        markUnclaimedUploadForSweep(connection, uploadId, now)
      ),
    finishSweep: (uploadId) =>
      journal.writeAutocommit((connection) => finishUploadSweep(connection, uploadId)),
    pruneClaims: () => {
      journal.writeAutocommit((connection) =>
        pruneAgentSessionAttachmentClaims(connection, {
          root: store.rootDir,
          recordedSessionIds: recorded
        })
      )
    },
    ...overrides
  }
}

async function seedUpload(
  uploadId: string,
  ageMs: number,
  file: string = 'shot.png'
): Promise<string> {
  const uploadDir = join(store.rootDir, uploadId)
  await mkdir(uploadDir, { recursive: true })
  await writeFile(join(uploadDir, file), 'bytes')
  const at = new Date(NOW - ageMs)
  await utimes(uploadDir, at, at)
  return join(uploadDir, file)
}

it('respects a live fitted-copy read when resuming a sweep marked by an older host', async () => {
  const uploadId = `fitted-${SENT}`
  const copy = await seedUpload(uploadId, OLD)
  const release = store.fittedImages.hold(copy)
  expect(release).toBeDefined()
  const finishSweep = vi.fn()
  const onUploadRemoved = vi.fn()
  const olderHostMark = facts({ listBeingSwept: () => [uploadId], finishSweep, onUploadRemoved })
  try {
    await sweepAgentSessionAttachments(store, olderHostMark, NOW)
    expect(await readFile(copy, 'utf8')).toBe('bytes')
    expect(finishSweep).not.toHaveBeenCalled()
  } finally {
    release?.()
  }
  await sweepAgentSessionAttachments(store, olderHostMark, NOW)
  await expect(readFile(copy)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(finishSweep).toHaveBeenCalledWith(uploadId)
  expect(onUploadRemoved).not.toHaveBeenCalled()
})

function claim(sessionId: string, path: string, required = true): void {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'image-ref', path }]
  }
  db.exec('BEGIN')
  try {
    claimAgentSessionAttachmentsInTransaction(db, {
      stateDirectory,
      sessionId,
      body,
      required,
      now: NOW
    })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function claimedSessions(): string[] {
  return db
    .prepare('SELECT session_id FROM agent_session_attachment_claims ORDER BY session_id')
    .all()
    .flatMap((row) =>
      typeof row === 'object' && row !== null && 'session_id' in row ? [String(row.session_id)] : []
    )
}

async function remaining(): Promise<string[]> {
  return (await readdir(store.rootDir).catch(() => [])).sort()
}

describe('sweepAgentSessionAttachments', () => {
  it('sweeps a fitted copy after its last reader and keeps its claimed original', async () => {
    const source = await seedUpload(SENT, OLD)
    await writeFile(source, PNG.sync.write(new PNG({ width: 8001, height: 1 })))
    claim('session-1', source)
    setAgentSessionAttachmentStore(store)
    const copy = await fitAgentImagePath(source)
    expect(copy).not.toBe(source)
    const first = store.fittedImages.hold(copy)!
    const second = store.fittedImages.hold(copy)!
    await utimes(dirname(copy), new Date(NOW - OLD), new Date(NOW - OLD))
    await sweepAgentSessionAttachments(store, facts(), NOW)
    expect(await readFile(copy)).toEqual(Buffer.from([1, 2, 3]))

    first()
    await sweepAgentSessionAttachments(store, facts(), NOW)
    expect(await readFile(copy)).toEqual(Buffer.from([1, 2, 3]))

    second()
    await sweepAgentSessionAttachments(store, facts(), NOW)
    await expect(readFile(copy)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(source)).toEqual(PNG.sync.write(new PNG({ width: 8001, height: 1 })))
  })

  it('keeps an upload any chat still claims: a /clear carry is a second holder', async () => {
    const path = await seedUpload(CARRIED, OLD)
    claim('session-1', path)
    claim('session-2', path, false)
    recorded = new Set(['session-2'])
    await sweepAgentSessionAttachments(store, facts(), NOW)
    expect(await remaining()).toEqual([CARRIED])
    expect(claimedSessions()).toEqual(['session-2'])
    recorded = new Set()
    await sweepAgentSessionAttachments(store, facts(), NOW)
    expect(claimedSessions()).toEqual([])
    await sweepAgentSessionAttachments(store, facts(), NOW)
    expect(await remaining()).toEqual([])
  })

  it('a send after the sweep marked an upload is refused, never sent without its file', async () => {
    const path = await seedUpload(UNSENT, OLD)
    expect(markUnclaimedUploadForSweep(db, UNSENT, NOW)).toBe(true)
    let refused: unknown
    try {
      claim('session-1', path)
    } catch (error) {
      refused = error
    }
    expect(isAgentSessionAttachmentExpiredError(refused)).toBe(true)
    expect(claimedSessions()).toEqual([])
  })

  it('keeps every old upload when item-mail retention cannot read its store', async () => {
    await seedUpload(UNSENT, OLD)
    const markForSweep = vi.fn(facts().markForSweep)
    await sweepAgentSessionAttachments(
      store,
      facts({
        markForSweep,
        retention: {
          isUnclaimed: () => true,
          uploads: async () => null
        }
      }),
      NOW
    )
    expect(await remaining()).toEqual([UNSENT])
    expect(markForSweep).not.toHaveBeenCalled()
  })

  it('sweeps an old upload when an opened item-mail store has no retained uploads', async () => {
    await seedUpload(UNSENT, OLD)
    await sweepAgentSessionAttachments(
      store,
      facts({
        retention: {
          isUnclaimed: () => true,
          uploads: async () => new Set()
        }
      }),
      NOW
    )
    expect(await remaining()).toEqual([])
  })

  it('judges no claim orphaned while the record list is incomplete', async () => {
    claim('session-1', await seedUpload(SENT, OLD))
    recorded = null
    await sweepAgentSessionAttachments(store, facts(), NOW)
    expect(claimedSessions()).toEqual(['session-1'])
    expect(await remaining()).toEqual([SENT])
  })
})
