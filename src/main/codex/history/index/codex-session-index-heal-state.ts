import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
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
  failed: Record<string, number>
}
export type LoadedCodexSessionIndexHealState = {
  state: CodexSessionIndexHealState
  existedOnDisk: boolean
  normalized: boolean
}

const emptyState = (systemSessionsRoot: string): CodexSessionIndexHealState => ({
  v: CODEX_SESSION_INDEX_HEAL_STATE_VERSION,
  systemSessionsRoot,
  failed: {}
})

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
  let raw: string
  try {
    raw = await readFile(paths.healStatePath, 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return {
        state: emptyState(paths.systemSessionsRoot),
        existedOnDisk: false,
        normalized: false
      }
    }
    console.warn('[codex-session-index-heal] Failed to read heal state:', error)
    return { state: emptyState(paths.systemSessionsRoot), existedOnDisk: true, normalized: true }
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
      return { state: emptyState(paths.systemSessionsRoot), existedOnDisk: true, normalized: true }
    }
    const unsupportedAt =
      typeof parsed.unsupportedAt === 'number' &&
      Number.isFinite(parsed.unsupportedAt) &&
      parsed.unsupportedAt > 0
        ? parsed.unsupportedAt
        : undefined
    const failed: Record<string, number> = {}
    let normalized = false
    if (parsed.failed && typeof parsed.failed === 'object' && !Array.isArray(parsed.failed)) {
      const entries = Object.entries(parsed.failed as Record<string, unknown>)
      for (const [k, v] of entries) {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          const id = k.toLowerCase()
          normalized ||= id !== k
          failed[id] = v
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
        failed: capFailedHealEntries(failed)
      },
      existedOnDisk: true,
      normalized
    }
  } catch {
    return { state: emptyState(paths.systemSessionsRoot), existedOnDisk: true, normalized: true }
  }
}

export function hasCodexSessionIndexHealStateChanged(
  loaded: LoadedCodexSessionIndexHealState,
  next: CodexSessionIndexHealState
): boolean {
  const nextKeys = Object.keys(next.failed)
  if (!loaded.existedOnDisk) {
    return next.unsupportedAt !== undefined || nextKeys.length > 0
  }
  if (loaded.normalized || loaded.state.unsupportedAt !== next.unsupportedAt) {
    return true
  }
  const prev = loaded.state.failed
  return (
    Object.keys(prev).length !== nextKeys.length || nextKeys.some((k) => prev[k] !== next.failed[k])
  )
}

export function writeCodexSessionIndexHealState(
  paths: CodexSessionIndexHealPaths,
  state: CodexSessionIndexHealState
): boolean {
  const payload: CodexSessionIndexHealState = {
    v: CODEX_SESSION_INDEX_HEAL_STATE_VERSION,
    systemSessionsRoot: paths.systemSessionsRoot,
    ...(state.unsupportedAt !== undefined ? { unsupportedAt: state.unsupportedAt } : {}),
    failed: capFailedHealEntries(state.failed)
  }
  try {
    mkdirSync(dirname(paths.healStatePath), { recursive: true })
    writeFileAtomically(paths.healStatePath, `${JSON.stringify(payload, null, 2)}\n`)
    return true
  } catch (error) {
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
