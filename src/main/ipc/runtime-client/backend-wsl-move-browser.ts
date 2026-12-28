import { app, BrowserWindow } from 'electron'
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
      (error.message === 'browser_route_partition_binding_conflict' ||
        error.message === 'wsl_move_browser_sessions_not_ready' ||
        error.message === 'browser_session_cookie_restore_incomplete')
    ) {
      throw error
    }
    // CDP and storage errors can contain cookie data.
    throw new Error(`wsl_move_browser_${action.kind}_failed`)
  }
}
