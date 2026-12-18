import { mimoCodeHookService } from '../../../mimo/hook-service'
import { restoreOrStripOverlayEnv } from '../../../../shared/agent-launch/startup/agent-overlay-env'
import { isMimoLaunchCommand, resolveMimocodeSourceConfigDir } from './pi-agent'
import type { BuildPtyHostEnvOptions } from './types'

/** Older builds redirected MIMOCODE_HOME; nested panes must not inherit that overlay, and Mimo launches get a scoped config overlay. */
export function applyMimocodeLaunchEnv(
  id: string,
  baseEnv: Record<string, string>,
  opts: BuildPtyHostEnvOptions,
  launchCommandHint: string | undefined
): void {
  restoreOrStripOverlayEnv(baseEnv, {
    primary: 'MIMOCODE_HOME',
    overlay: 'ORCA_MIMOCODE_HOME',
    source: 'ORCA_MIMOCODE_SOURCE_HOME'
  })
  restoreOrStripOverlayEnv(baseEnv, {
    primary: 'MIMOCODE_CONFIG_DIR',
    overlay: 'ORCA_MIMOCODE_CONFIG_DIR',
    source: 'ORCA_MIMOCODE_SOURCE_CONFIG_DIR',
    preserveExplicitPrimary: true
  })
  const mimoSourceConfigDir = resolveMimocodeSourceConfigDir(baseEnv)
  if (opts.agentStatusHooksEnabled && isMimoLaunchCommand(launchCommandHint)) {
    mimoCodeHookService.carryOverLegacyAuth({ ...process.env, ...baseEnv })
    const overlay = mimoCodeHookService.buildPtyEnv(id, mimoSourceConfigDir).MIMOCODE_CONFIG_DIR
    if (overlay && overlay !== mimoSourceConfigDir) {
      baseEnv.MIMOCODE_CONFIG_DIR = overlay
      baseEnv.ORCA_MIMOCODE_CONFIG_DIR = overlay
      if (mimoSourceConfigDir) {
        baseEnv.ORCA_MIMOCODE_SOURCE_CONFIG_DIR = mimoSourceConfigDir
      }
    }
  }
}
