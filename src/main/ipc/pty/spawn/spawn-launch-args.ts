import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnIpcArgs } from '../ipc/spawn-types'

/** The spawn request fields that shape a PTY's launch options. */
export type PtySpawnLaunchArgs = Pick<
  PtySpawnIpcArgs,
  | 'cols'
  | 'rows'
  | 'cell'
  | 'worktreeId'
  | 'trustWorktreeId'
  | 'connectionId'
  | 'launchConfig'
  | 'resumeProviderSession'
> & {
  launchAgent?: unknown
  command?: string
  commandDelivery?: PtySpawnOptions['commandDelivery']
  startupCommandDelivery?: PtySpawnOptions['startupCommandDelivery']
  tabId?: unknown
  shellOverride?: string
  telemetry?: { agent_kind?: unknown }
}
