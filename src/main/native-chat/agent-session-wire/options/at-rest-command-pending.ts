import { stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { agentSessionPinnedLaunchDirectory } from '../../../runtime/agent-session/records/agent-session-record-launch-directory'
import { atRestCommandContextReady } from './at-rest-command-context'
import type { AtRestCommandSource } from './at-rest-command-source'

type PendingEntry = {
  pending?: boolean
  pendingWork?: Promise<boolean>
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

/** Keeps `pending` raised until background enrichment finishes, then rescans only when it changed output. */
export function trackAtRestPendingWork(
  entry: PendingEntry,
  pendingUntil: Promise<boolean> | undefined,
  owns: () => boolean,
  onRescan: () => void
): void {
  if (!pendingUntil) {
    entry.pending = false
    entry.pendingWork = undefined
    return
  }
  entry.pending = true
  entry.pendingWork = pendingUntil
  void pendingUntil.then(
    (shouldRescan) => {
      if (!owns() || entry.pendingWork !== pendingUntil) {
        return
      }
      entry.pending = false
      entry.pendingWork = undefined
      if (shouldRescan) {
        onRescan()
      }
    },
    () => {
      if (owns() && entry.pendingWork === pendingUntil) {
        entry.pending = false
        entry.pendingWork = undefined
      }
    }
  )
}
