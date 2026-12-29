import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, writeFileSync } from 'node:fs'
import { access, readdir, stat, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  ensurePrivateDir,
  PRIVATE_FILE_MODE
} from '../../endpoint/publication/daemon-private-file-modes'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { getHistorySessionDirName } from './history-paths'

const QUARANTINE_DIR_NAME = '.recovery-quarantine'
const RECOVERY_PROTECTION_MARKER = '.unreadable-recovery'
// Set-aside histories stay until their tab closes, so repeated damage must not fill the disk.
const MAX_QUARANTINED_BYTES = 256 * 1024 * 1024

export type TerminalHistoryDirectoryFingerprint = string | null

export type HistoryRecoveryFreeze = {
  readonly sessionId: string
  readonly token: string
}

export type ActiveHistoryRecoveryFreeze = {
  handle: HistoryRecoveryFreeze
  fingerprint?: TerminalHistoryDirectoryFingerprint
}

export function isTerminalHistoryQuarantineEntry(name: string): boolean {
  return name === QUARANTINE_DIR_NAME
}

export function getTerminalHistoryQuarantineOwnerDir(basePath: string, sessionId: string): string {
  const sessionHash = createHash('sha256').update(sessionId).digest('hex')
  return join(basePath, QUARANTINE_DIR_NAME, sessionHash)
}

// Reference-count across managers so permission sweeps cannot change frozen recovery fingerprints.
const recoveryFrozenSessionDirs = new Map<string, number>()

export function markTerminalHistorySessionRecoveryFrozen(sessionDir: string): void {
  const key = resolve(sessionDir)
  recoveryFrozenSessionDirs.set(key, (recoveryFrozenSessionDirs.get(key) ?? 0) + 1)
}

export function unmarkTerminalHistorySessionRecoveryFrozen(sessionDir: string): void {
  const key = resolve(sessionDir)
  const held = recoveryFrozenSessionDirs.get(key)
  if (held === undefined) {
    return
  }
  if (held > 1) {
    recoveryFrozenSessionDirs.set(key, held - 1)
  } else {
    recoveryFrozenSessionDirs.delete(key)
  }
}

export async function isTerminalHistorySessionDirRecoveryProtectedAsync(
  sessionDir: string
): Promise<boolean> {
  const resolved = resolve(sessionDir)
  if (recoveryFrozenSessionDirs.has(resolved)) {
    return true
  }
  return access(join(sessionDir, RECOVERY_PROTECTION_MARKER)).then(
    () => true,
    () => recoveryFrozenSessionDirs.has(resolved)
  )
}

export function hasTerminalHistoryRecoveryProtection(basePath: string, sessionId: string): boolean {
  return existsSync(join(basePath, getHistorySessionDirName(sessionId), RECOVERY_PROTECTION_MARKER))
}

export async function hasTerminalHistoryRecoveryProtectionAsync(
  basePath: string,
  sessionId: string
): Promise<boolean> {
  return access(
    join(basePath, getHistorySessionDirName(sessionId), RECOVERY_PROTECTION_MARKER)
  ).then(
    () => true,
    () => false
  )
}

export async function clearTerminalHistoryRecoveryProtectionAsync(dir: string): Promise<void> {
  await unlink(join(dir, RECOVERY_PROTECTION_MARKER)).catch(() => {})
}

export function fingerprintTerminalHistorySession(
  basePath: string,
  sessionId: string
): TerminalHistoryDirectoryFingerprint {
  const sessionDir = join(basePath, getHistorySessionDirName(sessionId))
  if (!existsSync(sessionDir)) {
    return null
  }

  const fingerprint = createHash('sha256')
  const entries = readdirSync(sessionDir).sort()
  for (const name of ['.', ...entries]) {
    const stats = lstatSync(name === '.' ? sessionDir : join(sessionDir, name))
    fingerprint.update(name)
    fingerprint.update('\0')
    fingerprint.update(
      [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeMs, stats.ctimeMs].join(':')
    )
    fingerprint.update('\0')
  }
  return fingerprint.digest('hex')
}

async function quarantinedBytes(ownerDir: string): Promise<number> {
  const entries = await readdir(ownerDir, { recursive: true, withFileTypes: true }).catch(() => [])
  const sizes = await Promise.all(
    entries.map((entry) =>
      stat(join(entry.parentPath, entry.name)).then(
        ({ size }) => size,
        () => 0
      )
    )
  )
  return sizes.reduce((sum, size) => sum + size, 0)
}

export async function quarantineTerminalHistorySession(
  basePath: string,
  sessionId: string,
  expectedFingerprint: TerminalHistoryDirectoryFingerprint
): Promise<string> {
  const ownerDir = getTerminalHistoryQuarantineOwnerDir(basePath, sessionId)
  if ((await quarantinedBytes(ownerDir)) >= MAX_QUARANTINED_BYTES) {
    throw new Error('terminal_history_quarantine_full')
  }
  const actualFingerprint = fingerprintTerminalHistorySession(basePath, sessionId)
  if (actualFingerprint !== expectedFingerprint) {
    throw new Error('terminal_history_recovery_generation_changed')
  }

  const sessionDir = join(basePath, getHistorySessionDirName(sessionId))
  // Block future writers even if the quarantine rename fails.
  writeFileSync(join(sessionDir, RECOVERY_PROTECTION_MARKER), '', { mode: PRIVATE_FILE_MODE })
  ensurePrivateDir(ownerDir)
  const quarantineDir = join(ownerDir, randomUUID())
  // Another process can hold a file open on Windows, which blocks renaming its folder.
  await renameFileWithWindowsRetryAsync(sessionDir, quarantineDir)
  return quarantineDir
}
