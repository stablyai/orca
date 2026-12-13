export type InstalledBundleRendererRestartDeps = {
  isInstalledBundleReplaced: () => Promise<boolean>
  isQuitting: () => boolean
  restart: () => Promise<void>
  recordBreadcrumb: () => void
}

/**
 * A main renderer that dies after the bundle on disk was replaced cannot be reloaded: the new
 * renderer meets the old main process and dies or loads blank again. Only a restart recovers.
 */
export function createInstalledBundleRendererRestart(deps: InstalledBundleRendererRestartDeps): {
  onRendererGone: () => Promise<void>
  isRestartPending: () => boolean
} {
  let checking = false
  // Only a confirmed replacement holds back reloads; a slow or negative check must not strand the window.
  let pending = false
  return {
    onRendererGone: async () => {
      if (checking || pending || deps.isQuitting()) {
        return
      }
      checking = true
      try {
        if (!(await deps.isInstalledBundleReplaced()) || deps.isQuitting()) {
          return
        }
        pending = true
        deps.recordBreadcrumb()
        await deps.restart()
      } catch (error) {
        // A relaunch that never registered must hand recovery back to the reload path.
        pending = false
        console.warn(
          '[app] Failed to restart for replaced bundle after renderer exit:',
          error instanceof Error ? error.name : typeof error
        )
      } finally {
        checking = false
      }
    },
    isRestartPending: () => pending
  }
}
