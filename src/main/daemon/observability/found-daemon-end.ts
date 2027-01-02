import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { classifyDaemonAppVersionMatch } from '#shared/telemetry/daemon-adoption-telemetry'
import {
  telemetryRole,
  trackHelperEndFoundAtStart
} from '../../bun-runtime/bun-aot-helper-session-health'
import type { DaemonRun } from '../launch/bun-daemon-run-record'
import { helperForDaemon } from './daemon-runtime-health'

// A record that can't be settled is found again by the next launch of this session.
const reportedNonces = new Set<string>()

/** A terminal daemon that crashed while no app was connected; launchd reports those of macOS. */
export function reportFoundDaemonEnd({
  launchNonce,
  pid,
  runtime,
  appVersion
}: Pick<DaemonRun, 'launchNonce' | 'pid' | 'runtime' | 'appVersion'>): void {
  // One this session knew has its `exited` row.
  if (
    process.platform === 'darwin' ||
    reportedNonces.has(launchNonce) ||
    helperForDaemon(launchNonce)
  ) {
    return
  }
  reportedNonces.add(launchNonce)
  if (runtime === 'node') {
    console.warn(`[daemon] The last Node terminal daemon crashed (pid ${pid})`)
  }
  trackHelperEndFoundAtStart(
    {
      daemon_kind: 'terminal',
      ...(runtime === 'bun'
        ? { runtime_mode: 'bun_aot', ...telemetryRole('jit_daemon', true) }
        : { runtime_mode: 'electron_node', ...telemetryRole('daemon', false) })
    },
    {},
    classifyDaemonAppVersionMatch(appVersion, getAppEnvironment().getVersion())
  )
}
