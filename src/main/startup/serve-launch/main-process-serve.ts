import { app } from 'electron'
import { notifyServeSupervisorReady } from '../../updater/serve-update-handoff'
import { clearServeAbortPark } from '../../../shared/remote-runtime/serve-supervisor/serve-abort-park'
import { buildServePairingReadiness, servePublishMode } from '../../server/serve-pairing-readiness'
import { markProfileServedByOrcaServe } from '../../wsl/host-lifecycle/orca-serve-profile-marker'
import { serveNotices } from '../../server/serve-readiness'
import { isBrowserEngineSidecarLaunch } from '../../runtime/rpc/callers/browser-engine-sidecar-launch'
import { mainProcessState as state } from '../main-process-state'
import type { ServeOptions } from './serve-options'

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
      runtimeId: runtime.parts.host.getRuntimeId(),
      ...(await buildServePairingReadiness(options, runtimeRpc, app.getPath('userData'))),
      // WSL barrier fails open; pending warns clients PTY launch may still race repair.
      managedWslCliReconciliation: state.managedWslCliReconciliationStatus,
      notices: serveNotices(runtime.parts.host.getStatus())
    },
    output
  )
  void import('../../runtime/orchestration/worker-join/worker-join-host-install').then((m) =>
    m.installWorkerJoinHostFromRpc(runtimeRpc, app.getPath('userData'))
  )
  notifyServeSupervisorReady(runtime.parts.host.getRuntimeId())
  // Successful readiness disproves the previous serve-abort park.
  clearServeAbortPark(app.getPath('userData'))
  // The server's browser helper starts this way too, on a throwaway profile.
  if (!isBrowserEngineSidecarLaunch()) {
    await markProfileServedByOrcaServe(app.getPath('userData'))
  }
}
