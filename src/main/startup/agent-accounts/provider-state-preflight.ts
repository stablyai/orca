import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  getCodexSessionBackfillStateDirPath,
  getOrcaUserDataPath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../codex/configuration/homes/codex-home-paths'
import { createBackfillSummary } from '../../codex/history/backfill/codex-session-backfill-types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function inspect(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

// Only small, regular files can be evidence of an empty profile.
async function readMarker(path: string) {
  const file = await lstat(path)
  if (!file.isFile() || file.size > 4096) {
    throw new Error('Unexpected provider marker')
  }
  const bytes = await readFile(path)
  const record: unknown = JSON.parse(bytes.toString('utf8'))
  if (!isRecord(record)) {
    throw new Error('Invalid provider marker')
  }
  return { record, size: bytes.length }
}

async function hasRetainedPanes(): Promise<boolean> {
  const path = join(getOrcaUserDataPath(), 'codex-pane-accounts.json')
  if (!(await inspect(path))) {
    return false
  }
  return !isDeepStrictEqual((await readMarker(path)).record, { version: 2, panes: {} })
}

function validTimestamp(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

async function hasRuntimeState(userData: string): Promise<boolean> {
  const root = join(userData, 'codex-runtime-home')
  const home = resolveOrcaManagedCodexHomePath()
  const [dir, mirror] = await Promise.all([inspect(root), inspect(home)])
  if (dir && !dir.isDirectory()) {
    return true
  }
  if (mirror && (!mirror.isDirectory() || (await readdir(home)).length > 0)) {
    return true
  }
  if (!dir) {
    return false
  }
  const metadata = (await readdir(root)).filter((name) => join(root, name) !== home)
  if (!metadata.length) {
    return false
  }
  const markers = ['migration-v1-history.json', 'migration-v1.json']
  if (!mirror || !isDeepStrictEqual(metadata.sort(), markers)) {
    return true
  }
  const [{ record: history }, { record: migration }] = await Promise.all(
    markers.map((name) => readMarker(join(root, name)))
  )
  const { completedAt, ...counts } = migration
  return (
    !validTimestamp(completedAt) ||
    !isDeepStrictEqual(counts, { migratedHomeCount: 0 }) ||
    !isDeepStrictEqual(history, { historyImportSettled: true })
  )
}

async function hasSessionState(): Promise<boolean> {
  const root = getCodexSessionBackfillStateDirPath()
  const dir = await inspect(root)
  if (!dir) {
    return false
  }
  const files = ['audit.jsonl', 'backfill-complete.json', 'index-heal-complete.json']
  if (!dir.isDirectory() || !isDeepStrictEqual((await readdir(root)).sort(), files)) {
    return true
  }
  const [audit, backfill, heal] = await Promise.all(
    files.map((name) => readMarker(join(root, name)))
  )
  const { at, recordId, ...run } = audit.record
  const { completedAt: backfilledAt, ...baseline } = backfill.record
  const { completedAt: healedAt, ...index } = heal.record
  const systemSessionsRoot = join(getSystemCodexHomePath(), 'sessions')
  const summary = { ...createBackfillSummary(false), scanTruncated: false }
  // Recognize only the current writers' complete, zero-session pass. New formats need recovery.
  return (
    typeof at !== 'string' ||
    !Number.isFinite(Date.parse(at)) ||
    typeof recordId !== 'string' ||
    !recordId ||
    !isDeepStrictEqual(run, { action: 'run-summary', ...summary }) ||
    !validTimestamp(backfilledAt) ||
    !isDeepStrictEqual(baseline, {
      version: 4,
      systemSessionsRoot,
      coverage: 'full',
      launchActive: false,
      fullScanReplayRequired: false,
      baselineScannedFiles: 0,
      summary,
      pendingScanDates: [],
      needsFullScan: false
    }) ||
    !validTimestamp(healedAt) ||
    !isDeepStrictEqual(index, {
      version: 3,
      systemSessionsRoot,
      auditBytes: audit.size,
      healedThreads: 0,
      missingThreads: 0,
      failedThreads: 0
    })
  )
}

export async function hasProviderState(userData: string): Promise<boolean> {
  try {
    const state = await Promise.all([
      inspect(join(userData, 'codex-accounts')),
      inspect(join(userData, 'claude-profiles')),
      inspect(join(userData, 'claude-observed-config-dirs.json')),
      inspect(join(userData, 'antigravity-accounts')),
      hasRetainedPanes(),
      hasRuntimeState(userData),
      hasSessionState()
    ])
    return state.some(Boolean)
  } catch {
    // Unreadable or malformed state must go through account recovery.
    return true
  }
}
