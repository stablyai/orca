import { createHash } from 'node:crypto'
import path from 'node:path'
import type {
  AgentSessionRewindCheckpointUnavailableReason,
  AgentSessionRewindPartlyRestored
} from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import { GitCommandTimeoutError } from '../../../shared/git/commands/git-command-timeout'
import { CHECKPOINT_REFS_PREFIX } from './git-checkpoint-env'

export const BASELINE_CAPTURE_BUDGET_MS = 5_000
export const RESTORE_MUTATION_TIMEOUT_MS = 30_000
export const CLEANUP_TIMEOUT_MS = 15_000
export const MAX_READY_CHECKPOINTS_PER_SESSION = 30
export const MAX_TOTAL_ROWS_PER_SESSION = 50
export const ADMISSION_CAP_ROWS_PER_SESSION = 60
const MAX_TIMEOUT_CACHE = 128
export const TIMEOUT_STREAK_SKIP_THRESHOLD = 2
export const TIMEOUT_COOLDOWN_MS = 5 * 60_000

export function unavailableReasonForCheckpointStatus(
  status: 'capturing' | 'ready' | 'missing' | 'error' | 'stale' | 'deleting'
): AgentSessionRewindCheckpointUnavailableReason {
  if (status === 'missing') {
    return 'non-git'
  }
  if (status === 'error') {
    return 'capture-failed'
  }
  return 'checkpoint-unavailable'
}

export type RewindCheckpointWorkspaceBusyCheck = (
  cwd: string,
  wslDistro: string | null,
  excludingSessionId: string,
  signal?: AbortSignal
) => Promise<boolean>

export type RewindFileRestoreOutcome =
  | { ok: true }
  | {
      ok: false
      reason: AgentSessionRewindReason
      partlyRestored?: AgentSessionRewindPartlyRestored
    }

function scopeHash(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 24)
}

export function checkpointScopeRefPrefix(sessionId: string): string {
  return `${CHECKPOINT_REFS_PREFIX}/${scopeHash(sessionId)}/`
}

export function turnCheckpointRef(sessionId: string, itemId: string): string {
  const itemHash = createHash('sha256').update(itemId).digest('hex').slice(0, 20)
  return `${checkpointScopeRefPrefix(sessionId)}turn-${itemHash}`
}

export function workspaceLockKey(cwd: string, wslDistro: string | null): string {
  return `${wslDistro ?? ''}\0${wslDistro ? cwd : path.resolve(cwd)}`
}

export function isCheckpointTimeoutError(error: unknown): boolean {
  if (error instanceof GitCommandTimeoutError) {
    return true
  }
  if (error instanceof Error) {
    return error.name === 'TimeoutError' || error.name === 'AbortError'
  }
  return false
}

export function combineCheckpointSignals(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const controller = new AbortController()
  let expired = false
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason)
    return { signal: controller.signal, timedOut: () => false, cleanup: () => {} }
  }
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      expired = true
      controller.abort(new GitCommandTimeoutError(timeoutMs))
    }
  }, timeoutMs)
  const onCallerAbort = () => {
    clearTimeout(timer)
    controller.abort(callerSignal?.reason)
  }
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  return {
    signal: controller.signal,
    timedOut: () => expired,
    cleanup: () => {
      clearTimeout(timer)
      callerSignal?.removeEventListener('abort', onCallerAbort)
    }
  }
}

export {
  ACTIVE_RESTORE_SCOPE_TIMEOUT_MS,
  ACTIVE_RESTORE_WAIT_TIMEOUT_MS,
  isWorkspaceRestoreWaitTimeoutError,
  normalizeWorkspaceWslDistro,
  resolveWorkspaceScope,
  WORKSPACE_RESTORE_WAIT_TIMEOUT_MESSAGE,
  WorkspaceLockMap,
  WorkspaceRestoreWaitTimeoutError,
  workspaceScopesOverlap,
  type WorkspaceScope
} from './rewind-checkpoint-workspace-fence'

export class CheckpointTimeoutTracker {
  private readonly streaks = new Map<string, { count: number; lastAt: number }>()

  shouldSkip(key: string, now = Date.now()): boolean {
    const entry = this.streaks.get(key)
    if (!entry || entry.count < TIMEOUT_STREAK_SKIP_THRESHOLD) {
      return false
    }
    if (now - entry.lastAt >= TIMEOUT_COOLDOWN_MS) {
      // Allow one bounded recovery probe after cooldown.
      this.streaks.set(key, { count: TIMEOUT_STREAK_SKIP_THRESHOLD - 1, lastAt: now })
      return false
    }
    return true
  }

  noteTimeout(key: string, now = Date.now()): void {
    const next = (this.streaks.get(key)?.count ?? 0) + 1
    if (this.streaks.has(key)) {
      this.streaks.delete(key)
    } else if (this.streaks.size >= MAX_TIMEOUT_CACHE) {
      const oldest = this.streaks.keys().next().value
      if (oldest !== undefined) {
        this.streaks.delete(oldest)
      }
    }
    this.streaks.set(key, { count: next, lastAt: now })
  }

  clear(key: string): void {
    this.streaks.delete(key)
  }
}

export type GroupedCheckpointRefs = {
  cwd: string
  wslDistro: string | null
  gitCommonDir: string | null
  refs: string[]
  itemIds: string[]
}

export function groupCheckpointRefsByWorkspace(
  rows: readonly {
    itemId: string
    status: string
    cwd: string
    wslDistro: string | null
    gitCommonDir: string | null
    checkpointRef: string
  }[]
): GroupedCheckpointRefs[] {
  const groups = new Map<string, GroupedCheckpointRefs>()
  for (const row of rows) {
    const key = workspaceLockKey(row.cwd, row.wslDistro)
    const entry = groups.get(key) ?? {
      cwd: row.cwd,
      wslDistro: row.wslDistro,
      gitCommonDir: row.gitCommonDir,
      refs: [],
      itemIds: []
    }
    entry.itemIds.push(row.itemId)
    if (!entry.gitCommonDir && row.gitCommonDir) {
      entry.gitCommonDir = row.gitCommonDir
    }
    if (row.status !== 'missing') {
      entry.refs.push(row.checkpointRef)
    }
    groups.set(key, entry)
  }
  return [...groups.values()]
}
