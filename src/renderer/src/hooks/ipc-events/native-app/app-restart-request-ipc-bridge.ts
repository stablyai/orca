import { captureChunkRecoveryGuard } from '@/app-shell/startup/lazy-chunk-recovery-guards'

/** A space or pop-out window asked to restart; this window owns the close guards, so it prepares it. */
export function registerAppRestartRequestIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.app.onRestartRequested((chunkRecovery) => {
      const canRecover = chunkRecovery ? captureChunkRecoveryGuard() : undefined
      if (canRecover?.() === false) {
        return
      }
      window.api.app.restart(canRecover, chunkRecovery).catch((error: unknown) => {
        console.error('[app] Restart requested by another Orca window failed:', error)
      })
    })
  )
}
