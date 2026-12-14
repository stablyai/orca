import { isPluginSafeModeLaunch } from '../../shared/plugins/plugin-safe-mode'

let safeMode: boolean | undefined

/** Read once: safe mode holds for the whole process, whatever changes its env later. */
export function isPluginSafeMode(): boolean {
  safeMode ??= isPluginSafeModeLaunch(process.argv, process.env)
  return safeMode
}

/** Why: safe mode promises to leave saved plugin choices alone, so on/off and approval writes
 *  are refused for the session, from the Plugins page, the CLI and RPC alike. */
export function assertPluginChoicesWritable(): void {
  if (isPluginSafeMode()) {
    throw new Error(
      'Plugins cannot be turned on or off in safe mode. Quit Orca and open it normally first.'
    )
  }
}
