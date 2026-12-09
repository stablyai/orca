import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, relative } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { isTransientSqliteContention } from '../../../sqlite/sqlite-read-failure'
import {
  isCodexAppServerUnsupportedError,
  type CodexAppServerRpc
} from '../../app-server/codex-app-server-session'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'

export const CODEX_SESSION_INDEX_HEAL_STATE_VERSION = 1
export const HEAL_UNSUPPORTED_RETRY_INTERVAL_MS = 24 * 60 * 60 * 1000
export const HEAL_FAILED_THREAD_RETRY_INTERVAL_MS = 24 * 60 * 60 * 1000
export const HEAL_FAILED_STATE_MAX_ENTRIES = 2_000

export type CodexSessionIndexHealPaths = { systemSessionsRoot: string; healStatePath: string }
export type HealLedgerOutcome = 'healed' | 'missing' | 'failed'
export type PendingHealThread = { threadId: string; rolloutStamp: string; rolloutPath?: string }
type FailedHealEntry = number | { retryAt: number; rolloutName: string; rolloutDate?: string }
export type CodexSessionIndexHealState = {
  v: number
  systemSessionsRoot: string
  unsupportedAt?: number
  overflowRetryAt?: number
  failed: Record<string, FailedHealEntry>
}
export type LoadedCodexSessionIndexHealState = {
  state: CodexSessionIndexHealState
  existedOnDisk: boolean
  normalized: boolean
  /** True when on-disk JSON was corrupt or incompatible and requires a full rediscovery scan. */
  corrupt: boolean
  /** True on non-ENOENT fs read errors; healing must leave existing state untouched. */
  readError: boolean
}

const emptyState = (systemSessionsRoot: string): CodexSessionIndexHealState => ({
  v: CODEX_SESSION_INDEX_HEAL_STATE_VERSION,
  systemSessionsRoot,
  failed: {}
})

const positiveFinite = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export const getHealRetryTime = (entry: FailedHealEntry): number =>
  typeof entry === 'number' ? entry : entry.retryAt

export function parseRetryRollout(name: string, threadId: string) {
  if (name.length > 255 || /[\\/:]/.test(name)) {
    return null
  }
  const parsed = parseCodexRolloutThreadId(name)
  return parsed?.threadId === threadId ? parsed : null
}

export function recordFailedHealEntry(
  thread: PendingHealThread,
  sessionsRoot: string,
  previous: FailedHealEntry | undefined,
  retryAt: number
): FailedHealEntry {
  if (thread.rolloutPath) {
    const rolloutName = basename(thread.rolloutPath)
    if (parseRetryRollout(rolloutName, thread.threadId)) {
      const date = /^(\d{4})[/\\](\d{2})[/\\](\d{2})[/\\][^/\\]+$/.exec(
        relative(sessionsRoot, thread.rolloutPath)
      )
      const rolloutDate = date?.slice(1).join('-')
      if (rolloutDate && !thread.rolloutStamp.startsWith(rolloutDate)) {
        return { retryAt, rolloutName, rolloutDate }
      }
      return { retryAt, rolloutName }
    }
  }
  return typeof previous === 'object' ? { ...previous, retryAt } : retryAt
}

export function capFailedHealEntries(
  failed: Readonly<Record<string, FailedHealEntry>>,
  maxEntries = HEAL_FAILED_STATE_MAX_ENTRIES
): Record<string, FailedHealEntry> {
  const entries = Object.entries(failed)
  if (entries.length <= maxEntries) {
    return { ...failed }
  }
  entries.sort((a, b) => getHealRetryTime(b[1]) - getHealRetryTime(a[1]) || (a[0] < b[0] ? -1 : 1))
  return Object.fromEntries(entries.slice(0, maxEntries))
}

export async function readCodexSessionIndexHealState(
  paths: CodexSessionIndexHealPaths
): Promise<LoadedCodexSessionIndexHealState> {
  const emptyLoaded = (
    existedOnDisk: boolean,
    normalized: boolean,
    corrupt: boolean,
    readError: boolean
  ): LoadedCodexSessionIndexHealState => ({
    state: emptyState(paths.systemSessionsRoot),
    existedOnDisk,
    normalized,
    corrupt,
    readError
  })
  let raw: string
  try {
    raw = await readFile(paths.healStatePath, 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return emptyLoaded(false, false, false, false)
    }
    console.warn('[codex-session-index-heal] Failed to read heal state:', error)
    return emptyLoaded(true, false, false, true)
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      !isRecord(parsed) ||
      parsed.v !== CODEX_SESSION_INDEX_HEAL_STATE_VERSION ||
      !isRecord(parsed.failed) ||
      typeof parsed.systemSessionsRoot !== 'string' ||
      normalizeRuntimePathForComparison(parsed.systemSessionsRoot) !==
        normalizeRuntimePathForComparison(paths.systemSessionsRoot)
    ) {
      return emptyLoaded(true, true, true, false)
    }
    const unsupportedAt = positiveFinite(parsed.unsupportedAt)
    const overflowRetryAt = positiveFinite(parsed.overflowRetryAt)
    const failed: Record<string, FailedHealEntry> = {}
    const entries = Object.entries(parsed.failed)
    let normalized = entries.length > HEAL_FAILED_STATE_MAX_ENTRIES
    let corrupt = false
    for (const [key, value] of entries) {
      const id = key.toLowerCase()
      const record = isRecord(value) ? value : undefined
      const retryAt = positiveFinite(record ? record.retryAt : value)
      if (retryAt === undefined) {
        corrupt = true
        continue
      }
      normalized ||= id !== key
      const rolloutName = record?.rolloutName
      if (typeof rolloutName === 'string' && parseRetryRollout(rolloutName, id)) {
        const date = record?.rolloutDate
        const rolloutDate =
          typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined
        failed[id] = { retryAt, rolloutName, rolloutDate }
      } else {
        normalized ||= record !== undefined
        failed[id] = retryAt
      }
    }
    return {
      state: {
        v: CODEX_SESSION_INDEX_HEAL_STATE_VERSION,
        systemSessionsRoot: paths.systemSessionsRoot,
        ...(unsupportedAt !== undefined ? { unsupportedAt } : {}),
        ...(overflowRetryAt !== undefined ? { overflowRetryAt } : {}),
        failed: capFailedHealEntries(failed)
      },
      existedOnDisk: true,
      normalized: normalized || corrupt,
      corrupt,
      readError: false
    }
  } catch {
    return emptyLoaded(true, true, true, false)
  }
}

export function hasCodexSessionIndexHealStateChanged(
  loaded: LoadedCodexSessionIndexHealState,
  next: CodexSessionIndexHealState
): boolean {
  const nextKeys = Object.keys(next.failed)
  if (!loaded.existedOnDisk) {
    return (
      next.unsupportedAt !== undefined || next.overflowRetryAt !== undefined || nextKeys.length > 0
    )
  }
  const prev = loaded.state.failed
  return (
    loaded.normalized ||
    loaded.state.unsupportedAt !== next.unsupportedAt ||
    loaded.state.overflowRetryAt !== next.overflowRetryAt ||
    Object.keys(prev).length !== nextKeys.length ||
    nextKeys.some((k) => prev[k] !== next.failed[k])
  )
}

export async function writeCodexSessionIndexHealState(
  paths: CodexSessionIndexHealPaths,
  state: CodexSessionIndexHealState
): Promise<boolean> {
  const payload: CodexSessionIndexHealState = {
    v: CODEX_SESSION_INDEX_HEAL_STATE_VERSION,
    systemSessionsRoot: paths.systemSessionsRoot,
    ...(state.unsupportedAt !== undefined ? { unsupportedAt: state.unsupportedAt } : {}),
    ...(state.overflowRetryAt !== undefined ? { overflowRetryAt: state.overflowRetryAt } : {}),
    failed: capFailedHealEntries(state.failed)
  }
  const tmpPath = `${paths.healStatePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await mkdir(dirname(paths.healStatePath), { recursive: true })
    await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8')
    await rename(tmpPath, paths.healStatePath)
    return true
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    console.warn('[codex-session-index-heal] Failed to write heal state:', error)
    return false
  }
}

export const hasDueFailedHealThreads = (state: CodexSessionIndexHealState, now: number): boolean =>
  Object.values(state.failed).some((entry) => getHealRetryTime(entry) <= now)

export const isUnsupportedHealRetryDue = (
  state: CodexSessionIndexHealState,
  now: number
): boolean =>
  state.unsupportedAt !== undefined &&
  now - state.unsupportedAt >= HEAL_UNSUPPORTED_RETRY_INTERVAL_MS

export const isOverflowHealRetryDue = (state: CodexSessionIndexHealState, now: number): boolean =>
  state.overflowRetryAt !== undefined && now >= state.overflowRetryAt

export async function readCodexThreadForIndexHeal(
  rpc: CodexAppServerRpc,
  threadId: string,
  timeoutMs: number
): Promise<HealLedgerOutcome> {
  try {
    await rpc.request('thread/read', { threadId }, { timeoutMs })
    return 'healed'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // Transport errors, unsupported RPC and SQLite contention leave this read unreported for retry.
    if (
      isCodexAppServerUnsupportedError(error) ||
      !message.startsWith('codex app-server thread/read failed') ||
      isTransientSqliteContention(message)
    ) {
      throw error
    }
    return /no rollout found/i.test(message) ? 'missing' : 'failed'
  }
}
