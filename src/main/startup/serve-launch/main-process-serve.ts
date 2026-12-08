import { app } from 'electron'
import { notifyServeSupervisorReady } from '../../updater/serve-update-handoff'
import { clearServeAbortPark } from '../../../shared/remote-runtime/serve-supervisor/serve-abort-park'
import { findBundledWebClientRoot } from '../../../shared/web-client/bundled-web-client-root'
import { buildServePairingReadiness, servePublishMode } from '../../server/serve-pairing-readiness'
import { mainProcessState as state } from '../main-process-state'
import type { ServeOptions } from './serve-options'

export function getBundledWebClientRoot(): string | undefined {
  return findBundledWebClientRoot(app.getAppPath())
}

export async function printServeReady(options: ServeOptions): Promise<void> {
  const runtime = state.core.runtime
  const runtimeRpc = state.core.runtimeRpc
  if (!runtime || !runtimeRpc) {
    throw new Error('Runtime server must be initialized before printing serve readiness')
  }
  // Validate project root before pairing publication can persist a pending device.
  const output = servePublishMode(options)
  await state.core.serveReadinessPublisher.publish(
    {
      runtimeId: runtime.getRuntimeId(),
      ...(await buildServePairingReadiness(options, runtimeRpc, app.getPath('userData'))),
      // WSL barrier fails open; pending warns clients PTY launch may still race repair.
      managedWslCliReconciliation: state.managedWslCliReconciliationStatus
    },
    output
  )
  void import('../../runtime/orchestration/worker-join/worker-join-host-install').then((m) =>
    m.installWorkerJoinHostFromRpc(runtimeRpc, app.getPath('userData'))
  )
  notifyServeSupervisorReady(runtime.getRuntimeId())
  // Successful readiness disproves the previous serve-abort park.
  clearServeAbortPark(app.getPath('userData'))
}
