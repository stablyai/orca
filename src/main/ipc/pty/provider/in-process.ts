import { DegradedDaemonPtyProvider } from '../../../daemon/providers/routing/degraded-daemon-pty-provider'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { localProvider } from '../../../providers/pty/registry'

/** The installed provider, or the in-process one behind a degraded daemon provider. */
export const inProcessProvider = (): IPtyProvider =>
  localProvider instanceof DegradedDaemonPtyProvider ? localProvider.fallback : localProvider
