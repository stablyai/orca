import type { RuntimeWorktreeTerminalSleepResult } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

const UNREACHABLE_REMOTE_ERROR_CODES: ReadonlySet<string> = new Set([
  'runtime_environment_unavailable',
  'runtime_manually_disconnected'
])

/** True when `error` carries an application/RPC error code from the paired server rather than a transport or disconnect failure. */
export function isAnsweredRemoteError(error: unknown): boolean {
  if (!((error instanceof Error || isPlainRecord(error)) && 'code' in error)) {
    return false
  }
  if (typeof error.code !== 'string' || error.code.length === 0) {
    return false
  }
  if (UNREACHABLE_REMOTE_ERROR_CODES.has(error.code)) {
    return false
  }
  return !isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
}

/** One RPC to the paired server; rejects with the server's error `code` on a refusal. */
export type RemoteWorkspaceCall = (
  method: string,
  params: unknown,
  timeoutMs: number
) => Promise<unknown>

type RemoteTerminalListResult = {
  terminals: {
    connected: boolean
    ptyId: string | null
  }[]
  totalCount: number
  truncated: boolean
}

const LEGACY_SLEEP_VERIFY_ATTEMPTS = 8
const LEGACY_SLEEP_VERIFY_INTERVAL_MS = 250
const LEGACY_SLEEP_TIMEOUT_MS = 15_000
const LEGACY_SLEEP_RPC_TIMEOUT_MS = 5_000

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

export function assertVerifiedSleepResult(
  value: unknown
): asserts value is RuntimeWorktreeTerminalSleepResult & { postStopVerified: true } {
  if (
    !isPlainRecord(value) ||
    typeof value.stopped !== 'number' ||
    !Number.isInteger(value.stopped) ||
    value.stopped < 0 ||
    !isStringArray(value.stoppedPtyIds) ||
    !isStringArray(value.livePtyIds)
  ) {
    throw new Error('terminal_worktree_sleep_invalid_response')
  }
  if (value.postStopVerified === true) {
    if (value.postStopFailure !== undefined || value.remainingLivePtyIds !== undefined) {
      throw new Error('terminal_worktree_sleep_invalid_response')
    }
    return
  }
  const failure = value.postStopFailure
  if (failure === 'terminal_worktree_sleep_still_live') {
    if (!isStringArray(value.remainingLivePtyIds)) {
      throw new Error('terminal_worktree_sleep_invalid_response')
    }
    throw Object.assign(new Error(failure), {
      remainingLivePtyIds: value.remainingLivePtyIds
    })
  }
  if (failure === 'terminal_liveness_unavailable' && value.remainingLivePtyIds === undefined) {
    throw new Error(failure)
  }
  throw new Error('terminal_worktree_sleep_unverified')
}

function hasLiveListedTerminal(value: unknown): boolean | null {
  if (
    !isPlainRecord(value) ||
    !Array.isArray(value.terminals) ||
    !Number.isInteger(value.totalCount) ||
    (value.totalCount as number) < 0 ||
    typeof value.truncated !== 'boolean' ||
    value.truncated ||
    value.totalCount !== value.terminals.length
  ) {
    return null
  }
  for (const terminal of value.terminals as NonNullable<RemoteTerminalListResult['terminals']>) {
    if (
      !isPlainRecord(terminal) ||
      typeof terminal.connected !== 'boolean' ||
      (typeof terminal.ptyId !== 'string' && terminal.ptyId !== null)
    ) {
      return null
    }
    // Legacy disconnected/null renderer placeholders cannot prove physical PTY liveness.
    if (terminal.connected === true && typeof terminal.ptyId === 'string' && terminal.ptyId) {
      return true
    }
  }
  return false
}

async function waitForLegacySleepConvergence(
  call: RemoteWorkspaceCall,
  worktreeSelector: string,
  deadline: number
): Promise<void> {
  let lastFailure: unknown = null
  // A later disconnect cannot erase an answered refusal or evidence of a running PTY.
  let answered = false
  for (let attempt = 0; attempt < LEGACY_SLEEP_VERIFY_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      const delayMs = Math.min(LEGACY_SLEEP_VERIFY_INTERVAL_MS, deadline - Date.now())
      if (delayMs <= 0) {
        break
      }
      await new Promise<void>((resolve) => globalThis.setTimeout(resolve, delayMs))
    }
    try {
      const listTimeoutMs = legacySleepRpcTimeout(deadline)
      const result = await call(
        'terminal.list',
        {
          worktree: worktreeSelector,
          limit: 10_000,
          requireFreshPtyLiveness: true,
          includeVisualLayouts: false,
          includePreview: false
        },
        listTimeoutMs
      )
      answered = true
      const hasLiveTerminal = hasLiveListedTerminal(result)
      if (hasLiveTerminal === false) {
        return
      }
      if (hasLiveTerminal === true) {
        // Legacy listing can discover a PTY the graph-based stop missed; stop again after discovery.
        await call('terminal.stop', { worktree: worktreeSelector }, legacySleepRpcTimeout(deadline))
        lastFailure = null
      } else {
        lastFailure = new Error('terminal_list_invalid_response')
      }
    } catch (error) {
      answered ||= isAnsweredRemoteError(error)
      lastFailure = error
    }
  }
  const error = Object.assign(new Error('terminal_worktree_sleep_legacy_unverified'), { answered })
  throw lastFailure ? Object.assign(error, { cause: lastFailure }) : error
}

function legacySleepRpcTimeout(
  deadline: number,
  maxTimeoutMs = LEGACY_SLEEP_RPC_TIMEOUT_MS
): number {
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0) {
    throw new Error('terminal_worktree_sleep_legacy_timeout')
  }
  return Math.min(maxTimeoutMs, remainingMs)
}

/** Use verified terminal.sleep, or stop and poll older servers until no PTY is live; return their stopped handles. */
export async function requestRemoteWorktreeSleep(
  call: RemoteWorkspaceCall,
  worktreeId: string
): Promise<string[]> {
  const worktreeSelector = `id:${worktreeId}`
  try {
    const result = await call('terminal.sleep', { worktree: worktreeSelector }, 15_000)
    assertVerifiedSleepResult(result)
    return result.stoppedPtyIds
  } catch (error) {
    if (!isPlainRecord(error) || error.code !== 'method_not_found') {
      throw error
    }
  }

  // Legacy stop acknowledgements lack host verification; fresh polling must prove sleep.
  const legacyDeadline = Date.now() + LEGACY_SLEEP_TIMEOUT_MS
  await call(
    'terminal.stop',
    { worktree: worktreeSelector },
    legacySleepRpcTimeout(legacyDeadline, LEGACY_SLEEP_TIMEOUT_MS)
  )
  await waitForLegacySleepConvergence(call, worktreeSelector, legacyDeadline)
  return []
}
