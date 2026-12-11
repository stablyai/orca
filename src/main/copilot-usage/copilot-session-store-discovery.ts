import type { BigIntStats, Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { wslGatedStat } from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import type { CopilotUsageProcessedDatabase } from './types'

const SESSION_STORE_FILENAME = 'session-store.db'

export type CopilotSessionStoreCandidate = {
  path: string
  /** Host stores fail the scan on unexpected errors; WSL stores are best-effort extras. */
  origin: 'host' | 'wsl'
}

/** Read-only Copilot CLI token ledger; a relative COPILOT_HOME falls back to ~/.copilot. */
export function resolveCopilotSessionStorePath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir()
): string {
  return join(
    resolveAbsoluteDirOverride(env.COPILOT_HOME, join(homeDir, '.copilot')),
    SESSION_STORE_FILENAME
  )
}

/**
 * Host store first so it wins event-key claims; WSL homes come from the caller's confirmed
 * running-distro list (the AI Vault gate), never from a probe made here.
 */
export function listCopilotSessionStoreCandidates(
  env: NodeJS.ProcessEnv = process.env,
  wslHomeDirs: readonly string[] = [],
  homeDir: string = homedir()
): CopilotSessionStoreCandidate[] {
  const candidates: CopilotSessionStoreCandidate[] = [
    { path: resolveCopilotSessionStorePath(env, homeDir), origin: 'host' }
  ]
  for (const wslHome of wslHomeDirs) {
    const trimmed = wslHome.trim()
    if (!trimmed) {
      continue
    }
    const path = join(trimmed, '.copilot', SESSION_STORE_FILENAME)
    if (!candidates.some((candidate) => candidate.path === path)) {
      candidates.push({ path, origin: 'wsl' })
    }
  }
  return candidates
}

/** WSL UNC paths go through the transcript gate so a stalled distro cannot hang the scan. */
function statSessionStoreFile(path: string): Promise<Stats | BigIntStats> {
  return isWslUncPath(path) ? wslGatedStat(path, 'scan') : stat(path, { bigint: true })
}

export function isMissingFileError(error: unknown): boolean {
  if (!(error instanceof Error) || !('code' in error)) {
    return false
  }
  return error.code === 'ENOENT' || error.code === 'ENOTDIR'
}

/** dev:ino plus size and ns times (BigInt on the host); ctime catches rewrites that restore size and mtime. */
function fileStatToken(stats: Stats | BigIntStats): string | null {
  if (stats.ino === 0 || stats.ino === 0n) {
    return null
  }
  const times =
    'mtimeNs' in stats ? `${stats.mtimeNs}:${stats.ctimeNs}` : `${stats.mtimeMs}:${stats.ctimeMs}`
  return `${stats.dev}:${stats.ino}:${stats.size}:${times}`
}

export async function getProcessedCopilotDatabaseInfo(
  dbPath: string
): Promise<CopilotUsageProcessedDatabase> {
  const dbToken = fileStatToken(await statSessionStoreFile(dbPath))
  let walToken: string | null = 'no-wal'
  try {
    walToken = fileStatToken(await statSessionStoreFile(`${dbPath}-wal`))
  } catch (error) {
    // WAL absent is normal for a quiescent database; any other failure must not look quiescent.
    if (!isMissingFileError(error)) {
      walToken = null
    }
  }
  return {
    path: dbPath,
    fingerprint: dbToken === null || walToken === null ? null : `${dbToken}|${walToken}`
  }
}
