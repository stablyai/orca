/** Registers the `browser-cookies` rewrite store; the app's real sessions come from the caller. */
import { WSL_MOVE_BROWSER_COOKIES_STORE_ID } from '../../../../shared/wsl-move/wsl-move-browser-cookie-copy'
import {
  runWslMoveBrowserCookieCopy,
  type WslMoveBrowserCookieCopyDependencies
} from './wsl-move-browser-cookie-copy'
import { registerWslMoveDesktopRewriteStore } from './wsl-move-desktop-rewrite-stores'

/**
 * Register last among main stores: until browser sessions and a window exist it fails, which pauses
 * the stores after it in that pass too. The pass started once the first window shows finishes it.
 */
export function registerWslMoveBrowserCookieStore(
  dependencies: WslMoveBrowserCookieCopyDependencies
): void {
  let unflushed: string[] = []
  registerWslMoveDesktopRewriteStore({
    id: WSL_MOVE_BROWSER_COOKIES_STORE_ID,
    side: 'main',
    run: async (context) => {
      unflushed = await runWslMoveBrowserCookieCopy(dependencies, context)
    },
    flush: async () => {
      await Promise.all(unflushed.map((partition) => dependencies.flushCookies(partition)))
      unflushed = []
    }
  })
}
