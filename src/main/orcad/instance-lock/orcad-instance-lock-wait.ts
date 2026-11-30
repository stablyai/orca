import { acquireOrcadInstanceLock, type OrcadInstanceLockHooks } from './orcad-instance-lock'
import type { OrcadInstanceLock } from './orcad-instance-lock-hold'
import { OrcadInstanceLockError } from './orcad-data-root-privacy'
import { ORCAD_SHUTDOWN_DEADLINE_MS } from '../host-lifecycle/managed-stop/orcad-stop-deadlines'
import { DESKTOP_OWNER_POLL_MS } from '../../backend/backend-desktop-owner-watch'

const DEFAULT_LOCK_WAIT_POLL_MS = 250

/** Room for an exiting holder (or orphaned Linux backend) to finish stopping before refusing. */
export function instanceLockWaitBudgetMs(platform: NodeJS.Platform = process.platform): number {
  const ownerWatchSlack = platform === 'linux' ? 2 * DESKTOP_OWNER_POLL_MS : 0
  return ORCAD_SHUTDOWN_DEADLINE_MS + ownerWatchSlack
}

export type AcquireInstanceLockWithWaitOptions = {
  hooks?: OrcadInstanceLockHooks
  signal?: AbortSignal
  waitBudgetMs?: number
  pollIntervalMs?: number
  acquire?: typeof acquireOrcadInstanceLock
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export async function acquireOrcadInstanceLockWithWait(
  lockRoot: string,
  options: AcquireInstanceLockWithWaitOptions = {}
): Promise<OrcadInstanceLock> {
  const acquire = options.acquire ?? acquireOrcadInstanceLock
  const now = options.now ?? Date.now
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const waitBudgetMs = options.waitBudgetMs ?? instanceLockWaitBudgetMs()
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_LOCK_WAIT_POLL_MS
  const deadline = now() + waitBudgetMs

  while (!options.signal?.aborted) {
    try {
      return acquire(lockRoot, options.hooks)
    } catch (error) {
      if (
        !(error instanceof OrcadInstanceLockError) ||
        error.code !== 'orcad_instance_lock_held' ||
        now() >= deadline
      ) {
        throw error
      }
      const remainingMs = deadline - now()
      await sleep(Math.min(pollIntervalMs, Math.max(1, remainingMs)))
    }
  }
  throw options.signal.reason
}
