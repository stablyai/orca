import type {
  createRendererRecoveryReloadWatchdog,
  RendererRecoveryReloadWatchdog
} from './renderer-recovery-reload-watchdog'

type WatchdogArgs = Parameters<typeof createRendererRecoveryReloadWatchdog>[0]

export type LazyRendererRecoveryReloadWatchdog = {
  load: () => Promise<RendererRecoveryReloadWatchdog>
  notifyDocumentLoaded: () => void
  clear: () => void
  notifySystemResume: () => void
}

export function createLazyRendererRecoveryReloadWatchdog(
  args: WatchdogArgs
): LazyRendererRecoveryReloadWatchdog {
  let instance: RendererRecoveryReloadWatchdog | null = null
  let pending: Promise<RendererRecoveryReloadWatchdog> | null = null
  let cleared = false

  const load = (): Promise<RendererRecoveryReloadWatchdog> => {
    if (instance) {
      return Promise.resolve(instance)
    }
    if (!pending) {
      const next = import('./renderer-recovery-reload-watchdog')
        .then(({ createRendererRecoveryReloadWatchdog: create }) => {
          const created = create(args)
          if (cleared) {
            created.clear()
          }
          instance = created
          return created
        })
        .catch((error: unknown) => {
          if (pending === next) {
            pending = null
          }
          throw error
        })
      pending = next
    }
    return pending
  }

  return {
    load,
    notifyDocumentLoaded: () => instance?.notifyDocumentLoaded(),
    clear: () => {
      cleared = true
      instance?.clear()
    },
    notifySystemResume: () => instance?.notifySystemResume()
  }
}
