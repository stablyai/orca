import { stat } from 'node:fs/promises'
import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { agentSessionPinnedLaunchDirectory } from '../../../runtime/agent-session/records/agent-session-record-launch-directory'
import { atRestCommandContextReady } from './at-rest-command-context'
import type { AtRestCommandStamped } from './at-rest-command-stamp'
import type {
  AtRestCommandPending,
  AtRestCommandScan,
  AtRestCommandSource
} from './at-rest-command-source'

export type AtRestCommandPendingHandle = {
  cancel: () => void
}

type PendingEntry = {
  commands?: AgentSessionSlashCommand[]
  fromAgent?: boolean
  needsExplicitRescan?: boolean
  scannedAt: number
  failures: number
  stamped?: AtRestCommandStamped
  pending?: AtRestCommandPendingHandle
}

/** Cancels and detaches any active background enrichment owned by `entry`. */
export function clearAtRestPendingWork(entry: Pick<PendingEntry, 'pending'>): void {
  const active = entry.pending
  if (!active) {
    return
  }
  entry.pending = undefined
  active.cancel()
}

/** Commits a scan result, notifies listeners on change, and attaches any pending background enrichment. */
export function applyAtRestScanResult(
  entry: PendingEntry,
  result: AtRestCommandScan & { stamped?: AtRestCommandStamped },
  options: {
    scannedAt: number
    isCurrent: () => boolean
    owns: () => boolean
    notify: () => void
  }
): void {
  const { commands, fromAgent, stamped, needsExplicitRescan, pending } = result
  if (!options.isCurrent()) {
    pending?.cancel()
    return
  }
  entry.scannedAt = options.scannedAt
  entry.failures = 0
  entry.stamped = stamped
  entry.needsExplicitRescan = needsExplicitRescan === true
  // Refresh settles even when fallback cannot supersede an agent-provided list.
  if (entry.fromAgent && !fromAgent) {
    pending?.cancel()
    return
  }
  entry.fromAgent = fromAgent
  if (JSON.stringify(commands) !== JSON.stringify(entry.commands)) {
    entry.commands = commands
    options.notify()
  }
  trackAtRestPendingWork(entry, pending, options.owns, options.notify)
}

/** Resolves launch directory and account for one scan; returns null when the folder is definitively absent. */
export async function prepareAtRestScanContext(
  source: Pick<
    AtRestCommandSource,
    'resolveWorkspacePath' | 'resolveAccountHome' | 'missingWorkspaceIsFailure'
  >,
  record: AgentSessionRecord,
  signal: AbortSignal
): Promise<{ cwd: string; chat: AgentSessionRecord } | null> {
  const wait = <T>(work: Promise<T>): Promise<T> => waitForPromiseWithSignal(work, signal)
  await wait(Promise.resolve(atRestCommandContextReady()))
  const cwd =
    agentSessionPinnedLaunchDirectory(record) ??
    (await wait(source.resolveWorkspacePath(record.location.workspaceId)))
  const directory = await wait(stat(cwd)).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && isDefinitiveAbsence(error)) {
      return undefined
    }
    throw error
  })
  const accountHome =
    (await wait(Promise.resolve(source.resolveAccountHome?.()))) ?? record.accountHome
  signal.throwIfAborted()
  if (!directory?.isDirectory()) {
    if (source.missingWorkspaceIsFailure) {
      throw new Error('Command discovery workspace unavailable')
    }
    return null
  }
  return { cwd, chat: { ...record, accountHome } }
}

/** Tracks pending enrichment with cancellation ownership, incremental updates, and completion notifications. */
export function trackAtRestPendingWork(
  entry: PendingEntry,
  pending: AtRestCommandPending | undefined,
  owns: () => boolean,
  notify: () => void
): void {
  clearAtRestPendingWork(entry)
  if (!pending) {
    return
  }
  let unsubscribe = (): void => {}
  const handle: AtRestCommandPendingHandle = {
    cancel: () => {
      unsubscribe()
      pending.cancel()
    }
  }
  entry.pending = handle
  unsubscribe = pending.onUpdate((commands) => {
    if (!owns() || entry.pending !== handle) {
      return
    }
    if (JSON.stringify(commands) === JSON.stringify(entry.commands)) {
      return
    }
    entry.commands = commands
    notify()
  })
  const finish = (): void => {
    if (!owns() || entry.pending !== handle) {
      return
    }
    unsubscribe()
    entry.pending = undefined
    notify()
  }
  void pending.done.then(finish, finish)
}
