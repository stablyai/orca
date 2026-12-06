import { join } from 'node:path'
import { runExclusivelyForCodexTrustConfig } from '../toml/codex-trust-config-mutation-queue'
import {
  getCodexConfigTomlPath,
  getSystemCodexConfigTomlPath
} from '../../hooks/definitions/codex-hook-definition'

// Promotion, config sync and legacy cleanup mutate both homes; hold both lanes across awaits.
// Always acquire runtime before system to preserve lock order.
export function runExclusivelyForRuntimeAndSystemTrustConfig<T>(
  runtimeHomePath: string,
  run: () => Promise<T>,
  systemHomePath?: string
): Promise<T> {
  const systemTomlPath = systemHomePath
    ? join(systemHomePath, 'config.toml')
    : getSystemCodexConfigTomlPath()
  return runExclusivelyForCodexTrustConfig(getCodexConfigTomlPath(runtimeHomePath), () =>
    runExclusivelyForCodexTrustConfig(systemTomlPath, run)
  )
}
