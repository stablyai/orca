/** A space or pop-out window asked to restart; this window owns the close guards, so it prepares it. */
export function registerAppRestartRequestIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.app.onRestartRequested(() => {
      window.api.app.restart().catch((error: unknown) => {
        console.error('[app] Restart requested by another Quibo window failed:', error)
      })
    })
  )
}
