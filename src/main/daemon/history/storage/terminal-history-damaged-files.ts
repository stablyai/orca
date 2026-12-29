import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { ensurePrivateDirAsync } from '../../endpoint/publication/daemon-private-file-modes'
import type { SessionMeta } from './terminal-history-metadata'
import { getTerminalHistoryQuarantineOwnerDir } from './terminal-history-recovery-quarantine'
import { TERMINAL_HISTORY_SESSION_FILE_NAMES } from './terminal-history-session-files'

// Set-aside copies stay until their tab closes, so repeated damage must not fill the disk.
const MAX_SET_ASIDE_BYTES = 256 * 1024 * 1024

/** Damaged files stay the tab's history until a full save, screen included, replaces them. */
export type DamagedTerminalHistory = { basePath: string; sessionId: string; meta: SessionMeta }

/** Copies the damaged files aside, all or none, and returns the copies' folder. */
export async function copyDamagedTerminalHistoryAside(
  { basePath, sessionId }: DamagedTerminalHistory,
  sessionDir: string
): Promise<string> {
  const ownerDir = getTerminalHistoryQuarantineOwnerDir(basePath, sessionId)
  if ((await folderBytes(ownerDir)) >= MAX_SET_ASIDE_BYTES) {
    throw new Error('terminal_history_quarantine_full')
  }
  const copyDir = join(ownerDir, randomUUID())
  try {
    await ensurePrivateDirAsync(ownerDir)
    await ensurePrivateDirAsync(copyDir)
    for (const name of TERMINAL_HISTORY_SESSION_FILE_NAMES) {
      await copyFile(join(sessionDir, name), join(copyDir, name), constants.COPYFILE_FICLONE).catch(
        (error: unknown) => {
          if (!isFileMissing(error)) {
            throw error
          }
        }
      )
    }
    return copyDir
  } catch (error) {
    await rm(copyDir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

async function folderBytes(dir: string): Promise<number> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(
    (error: unknown) => {
      if (isFileMissing(error)) {
        return []
      }
      throw error
    }
  )
  const sizes = await Promise.all(
    entries.map((entry) =>
      stat(join(entry.parentPath, entry.name)).then(
        ({ size }) => size,
        (error: unknown) => {
          if (isFileMissing(error)) {
            return 0
          }
          throw error
        }
      )
    )
  )
  return sizes.reduce((sum, size) => sum + size, 0)
}
