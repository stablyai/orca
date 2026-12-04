import { existsSync, promises as fsPromises, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { getHistorySessionDirName } from './history-paths'
import { isValidTerminalHistorySize } from '../restoration/terminal-history-dimensions'
import {
  readTerminalHistoryJson,
  readTerminalHistoryJsonAsync
} from './terminal-history-file-reader'
import { TERMINAL_HISTORY_META_MAX_BYTES } from './terminal-history-file-limits'
import { daemonRuntimeOwner } from '../../transport/client/daemon-client-socket-connect'
import {
  PRIVATE_FILE_MODE,
  tightenPathMode,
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
}

export type SessionMetaRead =
  | { status: 'missing' }
  | { status: 'readable'; meta: SessionMeta }
  | { status: 'unreadable' }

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

export function readTerminalHistoryMetaFromDir(dir: string): SessionMeta | null {
  try {
    return JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf-8'))
  } catch {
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
    return { status: 'unreadable' }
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
  resizeModel: string | null
): SessionMeta {
  return {
    cwd: opts.cwd,
    cols: opts.cols,
    rows: opts.rows,
    startedAt: new Date().toISOString(),
    endedAt: null,
    exitCode: null,
    ...(resizeModel ? { resizeModel } : {})
  }
}

/** Restamps the model a fresh log is recorded against; null drops it (an older daemon). */
export function stampTerminalHistoryResizeModel(dir: string, resizeModel: string | null): void {
  const meta = readTerminalHistoryMetaFromDir(dir)
  if (!meta || meta.resizeModel === (resizeModel ?? undefined)) {
    return
  }
  const { resizeModel: _previous, ...rest } = meta
  writeTerminalHistoryMeta(dir, resizeModel ? { ...rest, resizeModel } : rest)
}

const probedCwdQueueByDir = new Map<string, Promise<void>>()
const syncMetaWriteVersionByDir = new Map<string, number>()
const latestSyncMetaByDir = new Map<string, SessionMeta>()

export function writeTerminalHistoryMeta(dir: string, meta: SessionMeta): void {
  const metaPath = join(dir, 'meta.json')
  writeFileSync(metaPath, JSON.stringify(meta, null, 2), { mode: PRIVATE_FILE_MODE })
  // Creation modes do not tighten existing files from older daemons.
  tightenPathMode(metaPath, PRIVATE_FILE_MODE)
  if (probedCwdQueueByDir.has(dir)) {
    syncMetaWriteVersionByDir.set(dir, (syncMetaWriteVersionByDir.get(dir) ?? 0) + 1)
    latestSyncMetaByDir.set(dir, { ...meta })
  }
}

export function updateTerminalHistoryMeta(dir: string, updates: Partial<SessionMeta>): void {
  if (daemonRuntimeOwner.aborted) {
    return
  }
  const meta = readTerminalHistoryMetaFromDir(dir)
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
        if (meta.lastProbedCwd === undefined) {
          return null
        }
        const { lastProbedCwd: _previous, ...rest } = meta
        return rest
      }
      if (meta.endedAt !== null || meta.lastProbedCwd === cwd) {
        return null
      }
      return { ...meta, lastProbedCwd: cwd }
    })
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

async function applySerializedMetaMutation(
  dir: string,
  transform: (meta: SessionMeta) => SessionMeta | null
): Promise<void> {
  const metaPath = join(dir, 'meta.json')
  let overwroteSinceSync = false
  for (let attempt = 0; attempt < 5 && !daemonRuntimeOwner.aborted; attempt++) {
    const versionBeforeRead = syncMetaWriteVersionByDir.get(dir) ?? 0
    const meta = overwroteSinceSync
      ? (latestSyncMetaByDir.get(dir) ?? (await readTerminalHistoryMetaFromDirAsync(dir)))
      : await readTerminalHistoryMetaFromDirAsync(dir)
    if ((syncMetaWriteVersionByDir.get(dir) ?? 0) !== versionBeforeRead) {
      continue
    }
    if (!meta || daemonRuntimeOwner.aborted) {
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
      () => (syncMetaWriteVersionByDir.get(dir) ?? 0) === versionBeforeRead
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
  isCurrent: () => boolean
): Promise<boolean> {
  // Serialized per directory by runSerializedMetaOp, so a fixed temp path bounds crash leftovers to one file.
  const tmpPath = `${metaPath}.tmp`
  const signal = daemonRuntimeOwner
  let renamed = false
  const stage = () =>
    fsPromises.writeFile(tmpPath, JSON.stringify(meta, null, 2), {
      flag: 'wx',
      mode: PRIVATE_FILE_MODE,
      signal
    })
  try {
    try {
      await stage()
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST' || signal.aborted) {
        throw error
      }
      // Reclaim the previous owner's fixed stage before opening a fresh inode.
      await fsPromises.unlink(tmpPath)
      await stage()
    }
    if (signal.aborted) {
      return false
    }
    await tightenPathModeAsync(tmpPath, PRIVATE_FILE_MODE)
    renamed = await renameFileWithWindowsRetryAsync(tmpPath, metaPath, isCurrent, { signal })
    return renamed
  } catch (error) {
    if (signal.aborted) {
      return false
    }
    throw error
  } finally {
    if (!renamed && !signal.aborted) {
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
