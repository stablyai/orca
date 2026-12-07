import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { SessionNotFoundError } from '../../protocol/daemon-errors'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'

/**
 * A legacy generation may predate the forge-credential strip (#44365), so a restore routed there only
 * reattaches. A session that ended after routing is recreated on the current daemon, never there.
 */
export async function spawnOnRoutedDaemon(
  opts: PtySpawnOptions,
  target: DaemonPtyAdapter,
  current: DaemonPtyAdapter
): Promise<{ result: PtySpawnResult; target: DaemonPtyAdapter }> {
  if (target === current || opts.attachOnly === true) {
    return { result: await target.spawn(opts), target }
  }
  try {
    return { result: await target.spawn({ ...opts, attachOnly: true }), target }
  } catch (error) {
    if (!(error instanceof SessionNotFoundError)) {
      throw error
    }
    return { result: await current.spawn(opts), target: current }
  }
}
