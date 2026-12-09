import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { isTransientSqliteContention } from '../../../sqlite/sqlite-read-failure'
import {
  isCodexAppServerUnsupportedError,
  type CodexAppServerRpc
} from '../../app-server/codex-app-server-session'

export const CODEX_SESSION_INDEX_HEAL_STATE_VERSION = 1
export const HEAL_UNSUPPORTED_RETRY_INTERVAL_MS = 24 * 60 * 60 * 1000
export const HEAL_FAILED_THREAD_RETRY_INTERVAL_MS = 24 * 60 * 60 * 1000
export const HEAL_FAILED_STATE_MAX_ENTRIES = 2_000

export type CodexSessionIndexHealPaths = { systemSessionsRoot: string; healStatePath: string }
export type HealLedgerOutcome = 'healed' | 'missing' | 'failed'
export type PendingHealThread = { threadId: string; rolloutStamp: string; rolloutPath?: string }
export type CodexSessionIndexHealState = {
  v: number
  systemSessionsRoot: string
  unsupportedAt?: number
  overflowRetryAt?: number
  failed: Record<string, number>
}
export type LoadedCodexSessionIndexHealState = {
  state: CodexSessionIndexHealState
  existedOnDisk: boolean
  normalized: boolean
  /** True when on-disk JSON was corrupt or incompatible and requires a full rediscovery scan. */
  corrupt: boolean
  /** True on non-ENOENT fs read errors; caller must abort without overwriting existing state. */
  readError: boolean
}

const emptyState = (systemSessionsRoot: string): CodexSessionIndexHealState => ({
  v: CODEX_SESSION_INDEX_HEAL_STATE_VERSION,
  systemSessionsRoot,
  failed: {}
})

const positiveFinite = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined

export function capFailedHealEntries(
  failed: Readonly<Record<string, number>>,
  maxEntries = HEAL_FAILED_STATE_MAX_ENTRIES
): Record<string, number> {
  const entries = Object.entries(failed)
  if (entries.length <= maxEntries) {
    return { ...failed }
  }
  entries.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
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
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      parsed.v !== CODEX_SESSION_INDEX_HEAL_STATE_VERSION ||
      typeof parsed.systemSessionsRoot !== 'string' ||
      normalizeRuntimePathForComparison(parsed.systemSessionsRoot) !==
        normalizeRuntimePathForComparison(paths.systemSessionsRoot)
    ) {
      return emptyLoaded(true, true, true, false)
    }
    const unsupportedAt = positiveFinite(parsed.unsupportedAt)
    const overflowRetryAt = positiveFinite(parsed.overflowRetryAt)
    const failed: Record<string, number> = {}
    let normalized = false
    if (parsed.failed && typeof parsed.failed === 'object' && !Array.isArray(parsed.failed)) {
      const entries = Object.entries(parsed.failed as Record<string, unknown>)
      for (const [k, v] of entries) {
        const retryAt = positiveFinite(v)
        if (retryAt !== undefined) {
          const id = k.toLowerCase()
          normalized ||= id !== k
          failed[id] = retryAt
        } else {
          normalized = true
        }
      }
      normalized ||= entries.length > HEAL_FAILED_STATE_MAX_ENTRIES
    } else if (parsed.failed !== undefined) {
      normalized = true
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
      normalized,
      corrupt: false,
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
  Object.values(state.failed).some((retryAt) => retryAt <= now)

export const isUnsupportedHealRetryDue = (
  state: CodexSessionIndexHealState,
  now: number
): boolean =>
  state.unsupportedAt !== undefined &&
  now - state.unsupportedAt >= HEAL_UNSUPPORTED_RETRY_INTERVAL_MS

export const isOverflowHealRetryDue = (state: CodexSessionIndexHealState, now: number): boolean =>
  state.overflowRetryAt !== undefined && now >= state.overflowRetryAt

const HEAL_PREP_YIELD_CHUNK = 4_000

/** Deduplicates candidates, excludes non-due failures, merges due failures, and yields to avoid >50ms blocks. */
export async function prepareDueHealCandidates(
  candidates: readonly PendingHealThread[],
  failed: Readonly<Record<string, number>>,
  now: number,
  shouldStop: () => boolean
): Promise<(PendingHealThread & { rolloutPaths?: readonly string[] })[] | null> {
  const dueById = new Map<string, PendingHealThread>()
  for (let i = 0; i < candidates.length; i += 1) {
    if (i > 0 && i % HEAL_PREP_YIELD_CHUNK === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (shouldStop()) {
        return null
      }
    }
    const c = candidates[i]
    const threadId = c.threadId.toLowerCase()
    if (failed[threadId] > now) {
      continue
    }
    dueById.set(threadId, { threadId, rolloutStamp: c.rolloutStamp, rolloutPath: c.rolloutPath })
  }
  for (const [threadId, retryAt] of Object.entries(failed)) {
    if (retryAt <= now && !dueById.has(threadId)) {
      dueById.set(threadId, { threadId, rolloutStamp: '' })
    }
  }
  const due = [...dueById.values()]
  let unsorted = false
  for (let i = 1; i < due.length; i += 1) {
    if (i % HEAL_PREP_YIELD_CHUNK === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (shouldStop()) {
        return null
      }
    }
    if (due[i - 1].rolloutStamp < due[i].rolloutStamp) {
      unsorted = true
      break
    }
  }
  if (unsorted) {
    if (due.length <= HEAL_PREP_YIELD_CHUNK) {
      due.sort((a, b) =>
        a.rolloutStamp < b.rolloutStamp ? 1 : a.rolloutStamp > b.rolloutStamp ? -1 : 0
      )
    } else if (!(await mergeSortDescendingByStamp(due, shouldStop))) {
      return null
    }
  }
  const out: (PendingHealThread & { rolloutPaths?: readonly string[] })[] = []
  for (let i = 0; i < due.length; i += 1) {
    if (i > 0 && i % HEAL_PREP_YIELD_CHUNK === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (shouldStop()) {
        return null
      }
    }
    const t = due[i]
    out.push(t.rolloutPath ? { ...t, rolloutPaths: [t.rolloutPath] } : t)
  }
  return out
}

async function mergeSortDescendingByStamp(
  items: PendingHealThread[],
  shouldStop: () => boolean
): Promise<boolean> {
  const n = items.length
  let src = items
  let dst: PendingHealThread[] = Array.from({ length: n })
  for (let width = 1; width < n; width *= 2) {
    let ops = 0
    for (let left = 0; left < n; left += width * 2) {
      const mid = Math.min(left + width, n)
      const right = Math.min(left + width * 2, n)
      let i = left
      let j = mid
      let k = left
      while (i < mid && j < right) {
        dst[k++] = src[i].rolloutStamp >= src[j].rolloutStamp ? src[i++] : src[j++]
      }
      while (i < mid) {
        dst[k++] = src[i++]
      }
      while (j < right) {
        dst[k++] = src[j++]
      }
      ops += right - left
      if (ops >= HEAL_PREP_YIELD_CHUNK) {
        ops = 0
        await new Promise<void>((resolve) => setImmediate(resolve))
        if (shouldStop()) {
          return false
        }
      }
    }
    ;[src, dst] = [dst, src]
  }
  if (src !== items) {
    items.splice(0, n, ...src)
  }
  return true
}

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
