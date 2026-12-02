import {
  resolveOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../../codex/configuration/homes/codex-home-paths'
import { runCodexHookFileTaskOffMain } from '../../../codex/trust/project-trust/codex-project-trust-worker-client'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../../codex/trust/hooks/codex-hook-trust-queue'
import { getCodexConfigTomlPath } from '../../../codex/hooks/definitions/codex-hook-definition'

type LegacySharedCodexConfigPaths = {
  sharedRuntimeHome: string
  systemCodexHome: string
}

export async function syncLegacySharedCodexConfigForRetainedPanes(
  paths?: LegacySharedCodexConfigPaths
): Promise<void> {
  try {
    const resolvedPaths = paths ?? {
      sharedRuntimeHome: resolveOrcaManagedCodexHomePath(),
      systemCodexHome: getSystemCodexHomePath()
    }
    const homes = {
      runtimeHomePath: resolvedPaths.sharedRuntimeHome,
      systemHomePath: resolvedPaths.systemCodexHome
    }
    await runExclusivelyForRuntimeAndSystemTrustConfig(
      homes.runtimeHomePath,
      () => runCodexHookFileTaskOffMain({ kind: 'legacyConfig', homes }),
      getCodexConfigTomlPath(homes.systemHomePath)
    )
  } catch (error) {
    // Retained-pane compatibility failures must not block real-home launches.
    console.warn('[codex-runtime-home] Failed to refresh legacy shared config:', error)
  }
}
