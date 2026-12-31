import type { RuntimeWorktreeTerminalSleepResult } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { isPlainRecord } from '#shared/validation/plain-record'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { EnvironmentRefusal } from './workspace-sleep-platform'

const UNREACHABLE_REMOTE_ERROR_CODES: ReadonlySet<string> = new Set([
  'remote_runtime_unavailable',
  'runtime_timeout',
  'runtime_unavailable',
  'reconnecting',
  'timeout',
  'runtime_environment_unavailable'
])

class UnverifiedLegacyStop extends Error {
  constructor(
    readonly lostContact: boolean,
    cause: unknown
  ) {
    super('terminal_worktree_sleep_legacy_unverified', { cause })
  }
}

// A local lookup can fail before dispatch. Keep the queue on hold for an unknown
// stop, but only let an explicit loss of contact authorize VM recovery.
export function remoteStopContact(error: unknown): 'lost' | 'unknown' | 'blocked' {
  if (error instanceof EnvironmentRefusal) {
    return 'blocked'
  }
  if (error instanceof UnverifiedLegacyStop) {
    return error.lostContact ? 'lost' : 'blocked'
  }
  if (error instanceof Error || isPlainRecord(error)) {
    if ('code' in error && typeof error.code === 'string' && error.code) {
      return UNREACHABLE_REMOTE_ERROR_CODES.has(error.code) ? 'lost' : 'blocked'
    }
    // Some transports report a disconnect without a code, unlike a manual disconnect.
    if (
      error.message === 'disconnect' ||
      error.message === 'Remote Orca runtime closed the connection.'
    ) {
      return 'lost'
    }
  }
  return 'unknown'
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

function assertVerifiedSleepResult(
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
  // A later disconnect cannot erase an admission failure, refusal or evidence of a running PTY.
  let recoveryBlocked = false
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
      recoveryBlocked = true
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
      recoveryBlocked ||= remoteStopContact(error) !== 'lost'
      lastFailure = error
    }
  }
  throw new UnverifiedLegacyStop(!recoveryBlocked && lastFailure !== null, lastFailure)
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
    if (!isMethodMissing(error, HOSTS_BEFORE.v1_4_151)) {
      throw error
    }
  }

  // Kept although such servers are refused: stopping running work there must still work.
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
