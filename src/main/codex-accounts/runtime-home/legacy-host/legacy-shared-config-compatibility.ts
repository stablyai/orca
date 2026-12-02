import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../../codex/configuration/homes/codex-home-paths'
import { syncSystemConfigIntoLegacySharedCodexHome } from '../../../codex/configuration/settings/codex-config-mirror'

type LegacySharedCodexConfigPaths = {
  sharedRuntimeHome: string
  systemCodexHome: string
}

export async function syncLegacySharedCodexConfigForRetainedPanes(
  paths?: LegacySharedCodexConfigPaths
): Promise<void> {
  try {
    const resolvedPaths = paths ?? {
      sharedRuntimeHome: getOrcaManagedCodexHomePath(),
      systemCodexHome: getSystemCodexHomePath()
    }
    await syncSystemConfigIntoLegacySharedCodexHome({
      runtimeHomePath: resolvedPaths.sharedRuntimeHome,
      systemHomePath: resolvedPaths.systemCodexHome
    })
  } catch (error) {
    // Retained-pane compatibility failures must not block real-home launches.
    console.warn('[codex-runtime-home] Failed to refresh legacy shared config:', error)
  }
}
