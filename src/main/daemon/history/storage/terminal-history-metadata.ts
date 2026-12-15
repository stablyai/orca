import { existsSync, promises as fsPromises, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { getHistorySessionDirName } from './history-paths'
import { isValidTerminalHistorySize } from '../restoration/terminal-history-dimensions'
import {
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

const metaQueueByDir = new Map<string, Promise<void>>()

export function writeTerminalHistoryMeta(dir: string, meta: SessionMeta): Promise<void> {
  return runSerializedMetaOp(dir, () => publishMeta(dir, meta))
}

export function updateTerminalHistoryMeta(
  dir: string,
  updates: Partial<SessionMeta>
): Promise<void> {
  return mutateMeta(dir, (meta) => ({ ...meta, ...updates }))
}

export function updateTerminalHistoryProbedCwd(dir: string, cwd: string | null): Promise<void> {
  return mutateMeta(dir, (meta) => {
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
}

function runSerializedMetaOp(dir: string, op: () => Promise<void>): Promise<void> {
  const previous = metaQueueByDir.get(dir) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(op)
  metaQueueByDir.set(dir, next)
  return next.finally(() => {
    if (metaQueueByDir.get(dir) === next) {
      metaQueueByDir.delete(dir)
    }
  })
}

export function stampTerminalHistoryResizeModelAsync(
  dir: string,
  resizeModel: string | null
): Promise<void> {
  return mutateMeta(dir, (meta) => {
    if (meta.resizeModel === (resizeModel ?? undefined)) {
      return null
    }
    const { resizeModel: _previous, ...rest } = meta
    return resizeModel ? { ...rest, resizeModel } : rest
  })
}

function mutateMeta(
  dir: string,
  transform: (meta: SessionMeta) => SessionMeta | null
): Promise<void> {
  return runSerializedMetaOp(dir, async () => {
    const meta = await readTerminalHistoryMetaFromDirAsync(dir)
    const next = meta && transform(meta)
    if (next) {
      await publishMeta(dir, next)
    }
  })
}

async function publishMeta(dir: string, meta: SessionMeta): Promise<void> {
  const metaPath = join(dir, 'meta.json')
  // Serialized per directory by runSerializedMetaOp, so a fixed temp path bounds crash leftovers to one file.
  const tmpPath = `${metaPath}.tmp`
  let renamed = false
  try {
    await fsPromises.writeFile(tmpPath, JSON.stringify(meta, null, 2), {
      mode: PRIVATE_FILE_MODE
    })
    await tightenPathModeAsync(tmpPath, PRIVATE_FILE_MODE)
    renamed = await renameFileWithWindowsRetryAsync(tmpPath, metaPath)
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
