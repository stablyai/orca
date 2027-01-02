import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { installOrcadDaemonProviderRelayRoute } from '../orcad/host-runtime/orcad-runtime-attachments'
import { admitOrcadProviderRelaySpawn } from '../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import type { Store } from '../persistence/loading-store/store'
import { trackManagedProviderRelayOwnership } from '../provider-relay/provider-relay-ownership'
import type { BackendCoreHost } from './core-runtime'
import type { BackendServiceCleanup } from './service-composition'
import type { createOrcadStartupTiming } from '../orcad/diagnostics/orcad-startup-timing'

export async function prepareBackendDaemon(
  loginEnvironment: Promise<unknown>,
  timed: ReturnType<typeof createOrcadStartupTiming>['time'],
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  host: Pick<BackendCoreHost, 'helperRuntime' | 'onProgress'>
) {
  const { startOrcadDaemon, stopOrcadDaemon } =
    await import('../orcad/daemon/orcad-daemon-supervision')
  // Adoption overlaps profile loading. Only a new daemon needs the desktop runtime choice.
  const daemonStartup = loginEnvironment.then(() =>
    timed('daemon', () => startOrcadDaemon(process.platform, host.helperRuntime, host.onProgress))
  )
  // Observed now: an early abort may never reach the await below.
  void daemonStartup.catch(() => {})
  // Registered first, so it runs last (cleanups run in reverse) and covers an import that throws
  // mid-spawn. It disconnects without killing daemon PTYs that must survive restart, after an
  // in-flight spawn settles; a failed one leaves only the disconnect to do.
  registerCleanup(() => daemonStartup.catch(() => {}).then(() => stopOrcadDaemon()))
  return {
    ready: daemonStartup,
    waitReady: () =>
      host.helperRuntime?.macosLoginSessionWatch
        ? timed('daemon-wait', () => daemonStartup)
        : daemonStartup
  }
}

export async function installBackendProviderRoutes(
  startup: Promise<unknown>,
  store: Pick<Store, 'getSettings' | 'getBots'>,
  desktop: boolean
): Promise<void> {
  if (!desktop || process.versions.bun) {
    installOrcadDaemonProviderRelayRoute(startup, store)
    return
  }
  const { installDesktopDaemonProviderRoutes, initializeDesktopProviderScope } =
    await import('../startup/pty-startup/daemon-provider-relay-binding')
  trackManagedProviderRelayOwnership()
  const ready = startup.catch(() => {})
  installDesktopDaemonProviderRoutes({
    appVersion: getAppEnvironment().getVersion(),
    store: () => store,
    daemonReady: () => ready,
    admitSpawn: admitOrcadProviderRelaySpawn
  })
  void ready.then(initializeDesktopProviderScope)
}
