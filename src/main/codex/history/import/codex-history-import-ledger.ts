import { constants, type BigIntStats } from 'node:fs'
import { copyFile, mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'

/** One import folder's day folder (or `archived_sessions`) as last read; older ledgers' `waiting` is ignored. */
export type ImportedFolder = {
  /** Its mtime when read; absent while it still needs another read. */
  mtimeNs?: string
}

export type ImportedSource = {
  /** `dev:ino` of the import folder; a replaced folder starts over. */
  identity: string
  /**
   * Rollout names (without `.zst`) already copied or found in the store, wherever they sit in the import folder
   * now (Codex archives by moving): never copied again, so one the user deleted stays deleted.
   */
  handled: string[]
  folders: Record<string, ImportedFolder>
  /** Set after a damaged ledger: passes only record names until one reads every folder. */
  seeding?: true
}

type ImportLedger = {
  version: 1
  sources: Record<string, ImportedSource>
  /**
   * Once a damaged file lost its record of handled names: every import folder it doesn't know
   * from then on only seeds, since any may have been one whose deletions it held.
   */
  recovered?: true
}

function emptyLedger(): ImportLedger {
  return { version: 1, sources: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isImportedFolder(value: unknown): value is ImportedFolder {
  return isRecord(value) && (value.mtimeNs === undefined || typeof value.mtimeNs === 'string')
}

function isImportedSource(value: unknown): value is ImportedSource {
  return (
    isRecord(value) &&
    typeof value.identity === 'string' &&
    (value.seeding === undefined || value.seeding === true) &&
    Array.isArray(value.handled) &&
    value.handled.every((name) => typeof name === 'string') &&
    isRecord(value.folders) &&
    Object.values(value.folders).every(isImportedFolder)
  )
}

// Parsed once per run: only this process writes the ledger, and every import keeps it current.
const loaded = new Map<string, Promise<ImportLedger>>()

/**
 * A missing ledger starts empty. A damaged one starts empty and `recovered`: which conversations
 * the user deleted is lost with it, so nothing already in an import folder is copied again.
 */
export function readImportLedger(path: string): Promise<ImportLedger> {
  let ledger = loaded.get(path)
  if (!ledger) {
    ledger = loadImportLedger(path)
    loaded.set(path, ledger)
    ledger.catch(() => loaded.delete(path))
  }
  return ledger
}

async function loadImportLedger(path: string): Promise<ImportLedger> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return emptyLedger()
    }
    throw error
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.sources)) {
      return { ...emptyLedger(), recovered: true }
    }
    const sources: Record<string, ImportedSource> = {}
    let damaged = false
    for (const [key, source] of Object.entries(parsed.sources)) {
      if (isImportedSource(source)) {
        sources[key] = source
      } else {
        damaged = true
      }
    }
    // A dropped entry lost its record of handled names like a damaged file does.
    return damaged || parsed.recovered === true
      ? { version: 1, sources, recovered: true }
      : { version: 1, sources }
  } catch {
    console.warn(`[codex-history-import] Damaged ledger ${path}; importing only new conversations`)
    return { ...emptyLedger(), recovered: true }
  }
}

// Ledgers whose last write failed: the cached copy is ahead of the file until a write succeeds.
const unsaved = new Set<string>()

export function hasUnsavedImportLedger(path: string): boolean {
  return unsaved.has(path)
}

/** Replaces `path` whole, so a crash mid-write leaves the previous contents. */
export async function replaceImportFile(
  path: string,
  contents: string | ((temporary: string) => Promise<void>)
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  try {
    await (typeof contents === 'string' ? writeFile(temporary, contents) : contents(temporary))
    await renameFileWithWindowsRetryAsync(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

/** Update a cloned checkpoint's tail, then atomically publish another complete v1 JSON ledger. */
export function createImportLedgerCheckpoint(
  path: string,
  ledger: ImportLedger,
  sourceKey: string
) {
  const source = ledger.sources[sourceKey]
  let canClone = process.platform === 'linux'
  let previous:
    | { names: number; offset: number; seeding: true | undefined; file: BigIntStats }
    | undefined
  const prepare = async (temporary: string): Promise<void> => {
    const suffix = `],"folders":${JSON.stringify(source.folders)}}}}`
    if (previous && source.seeding === previous.seeding) {
      const newNames = JSON.stringify(source.handled.slice(previous.names)).slice(1, -1)
      const delta = previous.names && newNames ? `,${newNames}` : newNames
      if (await cloneImportLedger(path, temporary, previous.file)) {
        await writeImportLedgerTail(temporary, previous.offset, delta + suffix)
        previous = {
          names: source.handled.length,
          offset: previous.offset + Buffer.byteLength(delta),
          seeding: source.seeding,
          file: await stat(temporary, { bigint: true })
        }
        return
      }
      canClone = false
      await writeFile(temporary, JSON.stringify(ledger))
      return
    }
    const siblings = Object.fromEntries(
      Object.entries(ledger.sources).filter(([key]) => key !== sourceKey)
    )
    const root = JSON.stringify({
      version: ledger.version,
      recovered: ledger.recovered,
      sources: siblings
    }).slice(0, -2)
    const fields = JSON.stringify({ identity: source.identity, seeding: source.seeding })
    const names = JSON.stringify(source.handled).slice(1, -1)
    const head = `${root}${Object.keys(siblings).length ? ',' : ''}${JSON.stringify(sourceKey)}:${fields.slice(0, -1)},"handled":[${names}`
    await writeFile(temporary, head + suffix)
    previous = {
      names: source.handled.length,
      offset: Buffer.byteLength(head),
      seeding: source.seeding,
      file: await stat(temporary, { bigint: true })
    }
  }

  return async (): Promise<void> => {
    unsaved.add(path)
    await replaceImportFile(path, canClone ? prepare : JSON.stringify(ledger)).catch(
      (error: unknown) => {
        previous = undefined
        throw error
      }
    )
    unsaved.delete(path)
  }
}

async function cloneImportLedger(
  path: string,
  temporary: string,
  expected: BigIntStats
): Promise<boolean> {
  try {
    const current = await stat(path, { bigint: true })
    if (
      current.dev !== expected.dev ||
      current.ino !== expected.ino ||
      current.mtimeNs !== expected.mtimeNs ||
      current.size !== expected.size
    ) {
      return false
    }
    await copyFile(path, temporary, constants.COPYFILE_FICLONE_FORCE)
    return true
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (isDefinitiveAbsence(error) || code === 'ENOTSUP' || code === 'EINVAL' || code === 'EXDEV') {
      return false
    }
    throw error
  }
}

async function writeImportLedgerTail(path: string, offset: number, content: string): Promise<void> {
  const file = await open(path, 'r+')
  try {
    const bytes = Buffer.from(content)
    const result = await file.write(bytes, 0, bytes.length, offset)
    if (result.bytesWritten !== bytes.length) {
      throw new Error('Incomplete Codex import ledger write')
    }
    await file.truncate(offset + bytes.length)
  } finally {
    await file.close()
  }
}
