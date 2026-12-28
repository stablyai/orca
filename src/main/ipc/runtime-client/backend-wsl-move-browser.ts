import { app, BrowserWindow } from 'electron'
import { mainProcessState } from '../../startup/main-process-state'
import type { BackendWslMoveBrowserAction } from '#shared/backend/backend-runtime-contract'
import { productionWslMoveBrowserCookieCopyDependencies } from '../../persistence/moving-wsl-projects/startup/wsl-move-main-registration'

export async function handleBackendWslMoveBrowser(
  action: BackendWslMoveBrowserAction
): Promise<unknown> {
  const browser = productionWslMoveBrowserCookieCopyDependencies(app.getPath('userData'))
  try {
    switch (action.kind) {
      case 'sessionsReady':
        // Cold startup must not wait for browser setup or windows that depend on the core.
        return (
          mainProcessState.backend?.getConnectionState().connected === true &&
          BrowserWindow.getAllWindows().some((window) => !window.isDestroyed()) &&
          (await browser.sessionsReady())
        )
      case 'orcaProfileId':
        return await browser.orcaProfileId()
      case 'listBrowserProfiles':
        return (await browser.listBrowserProfiles()).map(({ id, partition }) => ({ id, partition }))
      case 'resolveHostStorage':
        return await browser.resolveHostStorage(...action.args)
      case 'bindHostPartition':
        return await browser.bindHostPartition(...action.args)
      case 'copyCookies':
        return await browser.copyCookies(...action.args)
      case 'flushCookies':
        return await browser.flushCookies(...action.args)
    }
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === 'wsl_move_browser_sessions_not_ready' ||
        /^browser_[a-z_]+$/.test(error.message))
    ) {
      throw error
    }
    // CDP and storage errors can contain cookie data.
    throw new Error(`wsl_move_browser_${action.kind}_failed`)
  }
}
