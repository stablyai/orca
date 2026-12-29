import type {
  createRendererRecoveryReloadWatchdog,
  RendererRecoveryReloadWatchdog
} from './renderer-recovery-reload-watchdog'

type WatchdogArgs = Parameters<typeof createRendererRecoveryReloadWatchdog>[0]

type WatchdogLoad = Promise<RendererRecoveryReloadWatchdog | null>

export type LazyRendererRecoveryReloadWatchdog = {
  load: () => WatchdogLoad
  deferLaunchForLowCommitPrompt: RendererRecoveryReloadWatchdog['deferLaunchForLowCommitPrompt']
  notifyDocumentLoaded: () => void
  clear: () => void
  notifySystemResume: () => void
}

export function createLazyRendererRecoveryReloadWatchdog(
  args: WatchdogArgs
): LazyRendererRecoveryReloadWatchdog {
  let instance: RendererRecoveryReloadWatchdog | null = null
  let pending: WatchdogLoad | null = null
  let cleared = false

  const load = (): WatchdogLoad => {
    if (cleared) {
      return Promise.resolve(null)
    }
    if (instance) {
      return Promise.resolve(instance)
    }
    if (!pending) {
      const next = import('./renderer-recovery-reload-watchdog')
        .then(({ createRendererRecoveryReloadWatchdog: create }) => {
          // The window can close during import. Creating the watchdog reads its webContents.
          if (cleared || args.mainWindow.isDestroyed()) {
            return null
          }
          instance = create(args)
          return instance
        })
        .catch((error: unknown) => {
          if (pending === next) {
            pending = null
          }
          // The recovery timer that would await this import may already be cancelled.
          console.error('[window] Failed to load renderer recovery watchdog:', error)
          return null
        })
      pending = next
    }
    return pending
  }

  return {
    load,
    deferLaunchForLowCommitPrompt: (launch) =>
      instance?.deferLaunchForLowCommitPrompt(launch) ?? false,
    notifyDocumentLoaded: () => instance?.notifyDocumentLoaded(),
    clear: () => {
      cleared = true
      instance?.clear()
    },
    notifySystemResume: () => instance?.notifySystemResume()
  }
}
