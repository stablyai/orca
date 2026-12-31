import { existsSync, promises as fsPromises, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import type { CheckoutEntry } from '../../../git/worktrees/checkout-entry'
import type { MovedFolders } from '#shared/wsl-move/moved-folder-path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { getHistorySessionDirName } from './history-paths'
import { isValidTerminalHistorySize } from '../restoration/terminal-history-dimensions'
import {
  isTerminalHistoryContentError,
  readTerminalHistoryJson,
  readTerminalHistoryJsonAsync
} from './terminal-history-file-reader'
import { TERMINAL_HISTORY_META_MAX_BYTES } from './terminal-history-file-limits'
import {
  PRIVATE_FILE_MODE,
  tightenPathModeAsync
} from '../../endpoint/publication/daemon-private-file-modes'

export type SessionMeta = {
  cwd: string
  cols: number
  rows: number
  startedAt: string
  endedAt: string | null
  exitCode: number | null
  /** Absent from an older daemon's sessions (daemon-history-replay-pty.ts). */
  resizeModel?: string
  /** Latest probed process cwd since the last checkpoint, for shells without OSC 7. */
  lastProbedCwd?: string
  /** The workspace moved since the last checkpoint, so every folder recorded before is an old one. */
  movedFolders?: MovedFolders
  /** The linked checkout this process started in; absent from terminals older than the field. */
  checkout?: CheckoutEntry & { incarnationId: string }
}

export type SessionMetaRead =
  | { status: 'missing' }
  | { status: 'readable'; meta: SessionMeta }
  | { status: 'unreadable'; couldNotRead?: true }

export function readTerminalHistoryMeta(basePath: string, sessionId: string): SessionMetaRead {
  const metaPath = join(basePath, getHistorySessionDirName(sessionId), 'meta.json')
  if (!existsSync(metaPath)) {
    return { status: 'missing' }
  }
  try {
    const meta = readTerminalHistoryJson<unknown>(metaPath, TERMINAL_HISTORY_META_MAX_BYTES)
    return isSessionMeta(meta) ? { status: 'readable', meta } : { status: 'unreadable' }
  } catch (err) {
    // Concurrent cleanup or quarantine can remove metadata between the existence check and read.
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { status: 'missing' }
    }
    return { status: 'unreadable' }
  }
}

/** `onLocked` hears of a file that is there and could not be read just now. */
export function readTerminalHistoryMetaFromDir(
  dir: string,
  onLocked?: () => void
): SessionMeta | null {
  try {
    return JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf-8'))
  } catch (error) {
    if (!isFileMissing(error) && !isTerminalHistoryContentError(error)) {
      onLocked?.()
    }
    return null
  }
}

export async function readTerminalHistoryMetaAsync(
  basePath: string,
  sessionId: string
): Promise<SessionMetaRead> {
  const metaPath = join(basePath, getHistorySessionDirName(sessionId), 'meta.json')
  try {
    const meta = await readTerminalHistoryJsonAsync<unknown>(
      metaPath,
      TERMINAL_HISTORY_META_MAX_BYTES
    )
    return isSessionMeta(meta) ? { status: 'readable', meta } : { status: 'unreadable' }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { status: 'missing' }
    }
    return {
      status: 'unreadable',
      ...(isTerminalHistoryContentError(err) ? {} : { couldNotRead: true })
    }
  }
}

export async function readTerminalHistoryMetaFromDirAsync(
  dir: string
): Promise<SessionMeta | null> {
  try {
    return JSON.parse(await fsPromises.readFile(join(dir, 'meta.json'), 'utf-8'))
  } catch {
    return null
  }
}

/** A new session's meta, stamped with the resize model of the daemon hosting it. */
export function newTerminalHistoryMeta(
  opts: Pick<SessionMeta, 'cwd' | 'cols' | 'rows'>,
  resizeModel: string | null,
  now = Date.now()
): SessionMeta {
  return {
    cwd: opts.cwd,
    cols: opts.cols,
    rows: opts.rows,
    startedAt: new Date(now).toISOString(),
    endedAt: null,
    exitCode: null,
    ...(resizeModel ? { resizeModel } : {})
  }
}

const probedCwdQueueByDir = new Map<string, Promise<void>>()
const syncMetaWriteVersionByDir = new Map<string, number>()
const latestSyncMetaByDir = new Map<string, SessionMeta>()

export function writeTerminalHistoryMeta(dir: string, meta: SessionMeta): void {
  const metaPath = join(dir, 'meta.json')
  // A write that stops partway (full disk, crash) leaves truncated JSON that reads back unreadable.
  writeFileAtomically(metaPath, JSON.stringify(meta, null, 2), { mode: PRIVATE_FILE_MODE })
  if (probedCwdQueueByDir.has(dir)) {
    syncMetaWriteVersionByDir.set(dir, (syncMetaWriteVersionByDir.get(dir) ?? 0) + 1)
    latestSyncMetaByDir.set(dir, { ...meta })
  }
}

export function updateTerminalHistoryMeta(
  dir: string,
  updates: Partial<SessionMeta>,
  onLocked?: () => void
): void {
  const meta = readTerminalHistoryMetaFromDir(dir, onLocked)
  if (!meta) {
    return
  }
  Object.assign(meta, updates)
  writeTerminalHistoryMeta(dir, meta)
}

export function updateTerminalHistoryProbedCwd(dir: string, cwd: string | null): Promise<void> {
  return runSerializedMetaOp(dir, () =>
    applySerializedMetaMutation(dir, (meta) => {
      if (cwd === null) {
        if (meta.lastProbedCwd === undefined && meta.movedFolders === undefined) {
          return null
        }
        const { lastProbedCwd: _previous, movedFolders: _moved, ...rest } = meta
        return rest
      }
      if (meta.endedAt !== null || meta.lastProbedCwd === cwd) {
        return null
      }
      return { ...meta, lastProbedCwd: cwd }
    })
  )
}

export function recordTerminalHistoryCheckout(
  dir: string,
  checkout: NonNullable<SessionMeta['checkout']>
): Promise<void> {
  return runSerializedMetaOp(dir, () =>
    applySerializedMetaMutation(dir, (meta) => ({ ...meta, checkout }))
  )
}

/** One try without waiting, so a lock holds up no save. */
export function clearTerminalHistoryEnd(dir: string): Promise<void> {
  return runSerializedMetaOp(dir, () =>
    applySerializedMetaMutation(
      dir,
      (meta) => (meta.endedAt === null ? null : { ...meta, endedAt: null, exitCode: null }),
      1
    )
  )
}

function runSerializedMetaOp(dir: string, op: () => Promise<void>): Promise<void> {
  const previous = probedCwdQueueByDir.get(dir) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(op)
  probedCwdQueueByDir.set(dir, next)
  return next.finally(() => {
    if (probedCwdQueueByDir.get(dir) === next) {
      probedCwdQueueByDir.delete(dir)
      syncMetaWriteVersionByDir.delete(dir)
      latestSyncMetaByDir.delete(dir)
    }
  })
}

export function stampTerminalHistoryResizeModelAsync(
  dir: string,
  resizeModel: string | null
): Promise<void> {
  return runSerializedMetaOp(dir, () =>
    applySerializedMetaMutation(dir, (meta) => {
      if (meta.resizeModel === (resizeModel ?? undefined)) {
        return null
      }
      const { resizeModel: _previous, ...rest } = meta
      return resizeModel ? { ...rest, resizeModel } : rest
    })
  )
}

/** Works beside damaged metadata too, which the updates above leave alone. */
export function replaceTerminalHistoryMetaAsync(dir: string, meta: SessionMeta): Promise<void> {
  return runSerializedMetaOp(dir, async () => {
    await writeTerminalHistoryMetaAtomicallyAsync(join(dir, 'meta.json'), meta, () => true)
  })
}

async function applySerializedMetaMutation(
  dir: string,
  transform: (meta: SessionMeta) => SessionMeta | null,
  renameAttempts?: number
): Promise<void> {
  const metaPath = join(dir, 'meta.json')
  let overwroteSinceSync = false
  for (let attempt = 0; attempt < 5; attempt++) {
    const versionBeforeRead = syncMetaWriteVersionByDir.get(dir) ?? 0
    const meta = overwroteSinceSync
      ? (latestSyncMetaByDir.get(dir) ?? (await readTerminalHistoryMetaFromDirAsync(dir)))
      : await readTerminalHistoryMetaFromDirAsync(dir)
    if ((syncMetaWriteVersionByDir.get(dir) ?? 0) !== versionBeforeRead) {
      continue
    }
    if (!meta) {
      return
    }
    const transformed = transform(meta)
    const nextMeta = transformed ?? (overwroteSinceSync ? meta : null)
    if (!nextMeta) {
      return
    }
    const published = await writeTerminalHistoryMetaAtomicallyAsync(
      metaPath,
      nextMeta,
      () => (syncMetaWriteVersionByDir.get(dir) ?? 0) === versionBeforeRead,
      renameAttempts
    )
    if ((syncMetaWriteVersionByDir.get(dir) ?? 0) !== versionBeforeRead) {
      if (published) {
        overwroteSinceSync = true
      }
      continue
    }
    return
  }
}

async function writeTerminalHistoryMetaAtomicallyAsync(
  metaPath: string,
  meta: SessionMeta,
  isCurrent: () => boolean,
  attempts?: number
): Promise<boolean> {
  // Serialized per directory by runSerializedMetaOp, so a fixed temp path bounds crash leftovers to one file.
  const tmpPath = `${metaPath}.tmp`
  let renamed = false
  try {
    await fsPromises.writeFile(tmpPath, JSON.stringify(meta, null, 2), {
      mode: PRIVATE_FILE_MODE
    })
    await tightenPathModeAsync(tmpPath, PRIVATE_FILE_MODE)
    renamed = await renameFileWithWindowsRetryAsync(tmpPath, metaPath, isCurrent, { attempts })
    return renamed
  } finally {
    if (!renamed) {
      await fsPromises.rm(tmpPath, { force: true }).catch(() => {})
    }
  }
}

function isSessionMeta(value: unknown): value is SessionMeta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const meta = value as Partial<SessionMeta>
  return (
    typeof meta.cwd === 'string' &&
    typeof meta.startedAt === 'string' &&
    isValidTerminalHistorySize(meta.cols, meta.rows) &&
    (meta.endedAt === null || typeof meta.endedAt === 'string') &&
    (meta.exitCode === null || typeof meta.exitCode === 'number') &&
    (meta.resizeModel === undefined || typeof meta.resizeModel === 'string') &&
    (meta.lastProbedCwd === undefined || typeof meta.lastProbedCwd === 'string')
  )
}
