import { isPluginSafeModeLaunch } from '../../shared/plugins/plugin-safe-mode'

let safeMode: boolean | undefined

/** Read once: safe mode holds for the whole process, whatever changes its env later. */
export function isPluginSafeMode(): boolean {
  safeMode ??= isPluginSafeModeLaunch(process.argv, process.env)
  return safeMode
}
