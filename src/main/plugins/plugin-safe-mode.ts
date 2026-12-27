import {
  PLUGIN_SYSTEM_DISABLED_CODE,
  PluginCliError
} from '#shared/plugins/approval/plugin-cli-approval'
import { isPluginSafeModeLaunch } from '#shared/plugins/plugin-safe-mode'
import type { Automation } from '#shared/automations/automation-definition'

let safeMode: boolean | undefined

/** Read once: safe mode holds for the whole process, whatever changes its env later. */
export function isPluginSafeMode(): boolean {
  safeMode ??= isPluginSafeModeLaunch(process.argv, process.env)
  return safeMode
}

/** The backend core takes main's answer: `--safe-mode` reaches main's argv, not the child's. */
export function adoptPluginSafeMode(): void {
  safeMode = true
}

/** A plugin's automations do not start in safe mode; skipped in memory, so their saved state stays. */
export function isHeldBySafeMode(automation: Pick<Automation, 'createdBy'>): boolean {
  return (
    automation.createdBy?.kind === 'plugin' &&
    automation.createdBy.endedAt === undefined &&
    isPluginSafeMode()
  )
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

/** Why: in safe mode "turn plugins on" cannot help, so CLI and RPC refusals (install, update,
 *  uninstall, dev folders) name safe mode and the way out instead. */
export function assertNotPluginSafeModeForCli(): void {
  if (isPluginSafeMode()) {
    throw new PluginCliError(
      PLUGIN_SYSTEM_DISABLED_CODE,
      'Orca is in safe mode, so plugins cannot be installed, updated or changed this session.',
      { nextSteps: ['Ask the user to quit Orca and open it normally, then run the command again.'] }
    )
  }
}
