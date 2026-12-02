import { applyCodexDaemonOverride } from '../shared-server/codex-daemon-socket-path-guard'
import {
  applyCodexSharedSqliteHome,
  readCodexSharedSqliteHome
} from '../toml/config-toml-shared-sqlite-home'

// These values belong to the managed home, so the mirror carries them forward.
export function applyMeasuredRuntimeOwnedConfig(
  config: string,
  runtimeHomePath: string,
  previousConfig: string | null,
  daemonSocketPathExceedsLimit: boolean
): string {
  return applyCodexSharedSqliteHome(
    applyCodexDaemonOverride(config, runtimeHomePath, daemonSocketPathExceedsLimit),
    readCodexSharedSqliteHome(previousConfig ?? '')
  )
}
