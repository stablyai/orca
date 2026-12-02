import { runExclusivelyForCodexTrustConfigs } from '../toml/codex-trust-config-mutation-queue'
import {
  getCodexConfigTomlPath,
  getSystemCodexConfigTomlPath
} from '../../hooks/definitions/codex-hook-definition'

// Promotion, config sync and legacy cleanup mutate both homes in one transaction.
export function runExclusivelyForRuntimeAndSystemTrustConfig<T>(
  runtimeHomePath: string,
  run: () => Promise<T>,
  systemTomlPath: string = getSystemCodexConfigTomlPath()
): Promise<T> {
  return runExclusivelyForCodexTrustConfigs(
    [getCodexConfigTomlPath(runtimeHomePath), systemTomlPath],
    run
  )
}
