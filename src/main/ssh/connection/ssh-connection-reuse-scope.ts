import { AsyncLocalStorage } from 'node:async_hooks'
import type { SshConnection } from './ssh-connection'

type ReuseScope = { targetId: string; connection: SshConnection; active: boolean }

// Work allowed only the one SSH connection it was handed, never a replacement for it.
const reuseScope = new AsyncLocalStorage<ReuseScope>()

/**
 * Runs `work` over `connection` alone: a connect to its target inside `work` reuses it while it is
 * live and fails, rather than replacing it, once it is not (e.g. SSH dropped it into its reconnect
 * ladder, which stays SSH's to finish). The hold ends with `work`, so timers or queues it leaves
 * behind connect as usual, though still without asking.
 */
export async function runOverLiveSshConnection<T>(
  targetId: string,
  connection: SshConnection,
  work: () => Promise<T>
): Promise<T> {
  const scope: ReuseScope = { targetId, connection, active: true }
  try {
    return await reuseScope.run(scope, work)
  } finally {
    scope.active = false
  }
}

/** Whether this runs for a background redial, so SSH must refuse rather than ask. Also true for work left running once the hold has ended. */
export function isBackgroundSshWork(): boolean {
  return reuseScope.getStore() !== undefined
}

/** For what a background redial leaves behind to serve people's own requests, which may ask. */
export function runOutsideBackgroundSshWork<T>(work: () => T): T {
  return reuseScope.exit(work)
}

/** The connection a connect to `targetId` must reuse, inside `runOverLiveSshConnection` only. */
export function sshConnectionHeldForReuse(targetId: string): SshConnection | null {
  const scope = reuseScope.getStore()
  return scope?.active === true && scope.targetId === targetId ? scope.connection : null
}
