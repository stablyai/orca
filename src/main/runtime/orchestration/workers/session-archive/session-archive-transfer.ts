import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, rm, stat, statfs, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  SESSION_ARCHIVE_MANIFEST_FILE,
  SessionArchiveManifest,
  type SessionArchiveFile
} from './session-archive-manifest'
import {
  archiveOwnedBy,
  claimOwner,
  dropOwnerIfEmpty,
  markImportedTurn
} from './session-archive-owner'
import {
  dispatchArchiveDir,
  openSessionArchiveRoot,
  readLatestTurn,
  readVerifiedTurn,
  sha256File,
  turnDirName
} from './session-archive-store'

/** Raw bytes per chunk: base64 of it plus the request still fits a paired host's inbound frame. */
export const SESSION_ARCHIVE_CHUNK_BYTES = 512 * 1024
/** Kept in step with the staging prefix the store collects, so an abandoned import is collected too. */
const IMPORT_DIR_PREFIX = '.staging-import-'
// An import with no chunk for this long is dropped; each chunk extends it.
const IMPORT_IDLE_MS = 30 * 60 * 1000
const MAX_OPEN_IMPORTS = 8
const MAX_OPEN_IMPORTS_PER_CALLER = 2
const MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024
// Turn folders never change once published; one verification serves a whole copy.
const VERIFIED_TTL_MS = 30 * 60 * 1000

export type ArchiveTurnRef = { taskId: string; dispatchId: string }

type OpenImport = {
  ref: ArchiveTurnRef
  /** Who opened it: only the same caller may write to it or commit it. */
  owner: string
  dir: string
  files: Map<string, SessionArchiveFile>
  /** The manifest declared at begin, as written; the commit must name exactly it. */
  declared: string
  expiresAt: number
  /** Chunks and the commit of one import run one at a time. */
  queue: Promise<void>
}

const imports = new Map<string, OpenImport>()
const verified = new Map<string, { manifest: SessionArchiveManifest; at: number }>()

/** What a host can say about its newest whole turn of a Dispatch, and whose root it is in. */
export async function describeLatestTurn(
  userDataPath: string,
  ref: ArchiveTurnRef
): Promise<{ rootId: string; manifest: SessionArchiveManifest | null }> {
  const root = await openSessionArchiveRoot(userDataPath)
  const latest = await readLatestTurn(dispatchArchiveDir(root, ref.taskId, ref.dispatchId))
  if (latest) {
    verified.set(latest.dir, { manifest: latest.manifest, at: Date.now() })
  }
  return { rootId: root.rootId, manifest: latest?.manifest ?? null }
}

/** One chunk of a file the turn's manifest lists; anything else is refused. */
export async function readTurnChunk(
  userDataPath: string,
  ref: ArchiveTurnRef & { turn: number; path: string; offset: number }
): Promise<{ contentBase64: string; eof: boolean }> {
  const root = await openSessionArchiveRoot(userDataPath)
  const dir = join(dispatchArchiveDir(root, ref.taskId, ref.dispatchId), turnDirName(ref.turn))
  const manifest = await verifiedManifest(dir)
  const file = manifest.files.find((entry) => entry.path === ref.path)
  if (!file || ref.offset > file.bytes) {
    throw new Error('The requested archive file is not part of that turn.')
  }
  const length = Math.min(SESSION_ARCHIVE_CHUNK_BYTES, file.bytes - ref.offset)
  if (length === 0) {
    return { contentBase64: '', eof: true }
  }
  const handle = await open(join(dir, ...file.path.split('/')), 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, ref.offset)
    if (bytesRead === 0) {
      throw new Error(`The archive file ${file.path} ended before its recorded size.`)
    }
    return {
      contentBase64: buffer.subarray(0, bytesRead).toString('base64'),
      eof: ref.offset + bytesRead >= file.bytes
    }
  } finally {
    await handle.close()
  }
}

/**
 * Opens an import of one turn, declared whole up front: its manifest names every file and size, so
 * a chunk outside it is refused and nothing grows past what was declared. The first caller to bring
 * a Dispatch's archive here owns it; no other caller may add to it.
 */
export async function beginTurnImport(
  userDataPath: string,
  ref: ArchiveTurnRef & { owner: string; manifest: unknown }
): Promise<{ rootId: string; importId: string }> {
  expireImports()
  const manifest = SessionArchiveManifest.parse(ref.manifest)
  if (manifest.taskId !== ref.taskId || manifest.dispatchId !== ref.dispatchId) {
    throw new Error('The import manifest belongs to another Dispatch.')
  }
  const ownOpen = [...imports.values()].filter((entry) => entry.owner === ref.owner).length
  if (imports.size >= MAX_OPEN_IMPORTS || ownOpen >= MAX_OPEN_IMPORTS_PER_CALLER) {
    throw new Error('This host is already taking in as many archives as it allows; try again soon.')
  }
  // Reserved before the first await, so concurrent begins cannot all pass the cap.
  const importId = randomUUID()
  const pending: OpenImport = {
    ref,
    owner: ref.owner,
    dir: '',
    files: new Map(manifest.files.map((file) => [file.path, file])),
    declared: JSON.stringify(manifest),
    expiresAt: Date.now() + IMPORT_IDLE_MS,
    queue: Promise.resolve()
  }
  imports.set(importId, pending)
  let claimed = false
  try {
    const root = await openSessionArchiveRoot(userDataPath)
    const dispatchDir = dispatchArchiveDir(root, ref.taskId, ref.dispatchId)
    await mkdir(dispatchDir, { recursive: true, mode: 0o700 })
    claimed = await claimOwner(dispatchDir, ref.owner)
    const declared = manifest.files.reduce((sum, file) => sum + file.bytes, 0)
    const space = await statfs(dispatchDir)
    if (space.bavail * space.bsize < MIN_FREE_BYTES + declared) {
      throw new Error('The session archive here has too little free space for this turn.')
    }
    pending.dir = join(dispatchDir, `${IMPORT_DIR_PREFIX}${importId}`)
    await mkdir(pending.dir, { mode: 0o700 })
    // Empty files get no chunk; they exist from the start.
    for (const file of manifest.files.filter((entry) => entry.bytes === 0)) {
      const path = join(pending.dir, ...file.path.split('/'))
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFile(path, '', { mode: 0o600 })
    }
    return { rootId: root.rootId, importId }
  } catch (error) {
    imports.delete(importId)
    if (pending.dir) {
      await rm(pending.dir, { recursive: true, force: true })
    }
    // Another open import of the same archive still stands on this claim.
    const sibling = [...imports.values()].some(
      (other) => other.ref.taskId === ref.taskId && other.ref.dispatchId === ref.dispatchId
    )
    if (claimed && !sibling) {
      await dropOwnerIfEmpty(pending.ref, userDataPath)
    }
    throw error
  }
}

/** Appends one chunk at the file's current end; a repeated chunk is refused, never doubled. */
export function writeTurnChunk(
  ref: ArchiveTurnRef & {
    owner: string
    importId: string
    path: string
    offset: number
    contentBase64: string
  }
): Promise<{ size: number }> {
  const pending = requireImport(ref)
  return serialized(pending, async () => {
    const file = pending.files.get(ref.path)
    const bytes = Buffer.from(ref.contentBase64, 'base64')
    if (!file || bytes.length === 0 || ref.offset + bytes.length > file.bytes) {
      throw new Error(`The chunk for ${ref.path} is not part of the declared turn.`)
    }
    const target = join(pending.dir, ...file.path.split('/'))
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    const size = await stat(target).then(
      (info) => info.size,
      () => 0
    )
    if (size !== ref.offset) {
      // The sender resumes from here after a lost answer.
      return { size }
    }
    await writeFile(target, bytes, { flag: 'a', mode: 0o600 })
    await utimes(pending.dir, new Date(), new Date())
    pending.expiresAt = Date.now() + IMPORT_IDLE_MS
    return { size: size + bytes.length }
  })
}

/** Checks every file against the declared manifest, writes it last and publishes the turn whole. */
export function commitTurnImport(
  userDataPath: string,
  ref: ArchiveTurnRef & { owner: string; importId: string; manifest: unknown }
): Promise<{ turn: number }> {
  const pending = requireImport(ref)
  return serialized(pending, async () => {
    imports.delete(ref.importId)
    try {
      const manifest = SessionArchiveManifest.parse(ref.manifest)
      if (JSON.stringify(manifest) !== pending.declared) {
        throw new Error('The committed manifest is not the one the import declared.')
      }
      if (!(await archiveOwnedBy(userDataPath, ref, pending.owner))) {
        throw new Error('This archive no longer belongs to the importing coordinator.')
      }
      await verifyFiles(pending.dir, manifest.files)
      await markImportedTurn(pending.dir, pending.owner)
      await writeFile(join(pending.dir, SESSION_ARCHIVE_MANIFEST_FILE), pending.declared, {
        mode: 0o600
      })
      const root = await openSessionArchiveRoot(userDataPath)
      const target = join(
        dispatchArchiveDir(root, ref.taskId, ref.dispatchId),
        turnDirName(manifest.turn)
      )
      const exists = await stat(target).then(
        () => true,
        () => false
      )
      if (!exists) {
        await rename(pending.dir, target)
      }
      return { turn: manifest.turn }
    } finally {
      await rm(pending.dir, { recursive: true, force: true })
    }
  })
}

/** Drops an import the sender gave up on. */
export async function abortTurnImport(
  ref: ArchiveTurnRef & { owner: string; importId: string }
): Promise<void> {
  const pending = imports.get(ref.importId)
  if (pending && pending.owner === ref.owner) {
    imports.delete(ref.importId)
    await serialized(pending, () => rm(pending.dir, { recursive: true, force: true }))
  }
}

function serialized<T>(pending: OpenImport, run: () => Promise<T>): Promise<T> {
  const next = pending.queue.then(run, run)
  pending.queue = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

function requireImport(ref: ArchiveTurnRef & { owner: string; importId: string }): OpenImport {
  expireImports()
  const pending = imports.get(ref.importId)
  if (
    !pending ||
    !pending.dir ||
    pending.owner !== ref.owner ||
    pending.ref.taskId !== ref.taskId ||
    pending.ref.dispatchId !== ref.dispatchId
  ) {
    throw new Error('Unknown archive import.')
  }
  return pending
}

function expireImports(): void {
  const now = Date.now()
  for (const [id, pending] of imports) {
    if (pending.expiresAt < now) {
      imports.delete(id)
      if (pending.dir) {
        void rm(pending.dir, { recursive: true, force: true })
      }
    }
  }
}

async function verifiedManifest(dir: string): Promise<SessionArchiveManifest> {
  const cached = verified.get(dir)
  if (cached && Date.now() - cached.at < VERIFIED_TTL_MS) {
    return cached.manifest
  }
  const manifest = await readVerifiedTurn(dir)
  verified.set(dir, { manifest, at: Date.now() })
  return manifest
}

async function verifyFiles(base: string, files: SessionArchiveFile[]): Promise<void> {
  for (const file of files) {
    const path = join(base, ...file.path.split('/'))
    if ((await sha256File(path).catch(() => '')) !== file.sha256) {
      throw new Error(`The imported archive file ${file.path} does not match its checksum.`)
    }
  }
}
