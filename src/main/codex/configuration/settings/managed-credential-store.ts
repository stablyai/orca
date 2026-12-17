import { resolveOrcaManagedCodexHomePath } from '../homes/codex-home-paths'
import type { CodexSettingsPromotionHomes } from './config-settings-promotion'
import { findCodexTopLevelString } from '../toml/config-toml-top-level-string'

const STORE = 'cli_auth_credentials_store'
type Store = 'keyring' | 'auto' | 'file'

export function configuredCredentialStore(config: string): Store {
  const value = findCodexTopLevelString(config.replace(/^\uFEFF/, ''), STORE)?.value
  return value === 'keyring' || value === 'auto' ? value : 'file'
}

export function withCredentialStore(config: string, store: Store): string {
  const current = findCodexTopLevelString(config.replace(/^\uFEFF/, ' '), STORE)
  if (!current) {
    return store === 'file' ? config : config.replace(/^\uFEFF?/, `$&${STORE} = "${store}"\n`)
  }
  return current.value === store
    ? config
    : `${config.slice(0, current.start)}"${store}"${config.slice(current.end)}`
}

// A seeded account keeps its choice, an older home without a setting keeps the file default.
export function preserveLoginStore(
  homes: CodexSettingsPromotionHomes,
  runtime: string | null,
  system: string
): string {
  return process.platform === 'linux' &&
    !homes.guestHome &&
    homes.runtimeHomePath !== homes.systemHomePath &&
    homes.runtimeHomePath !== resolveOrcaManagedCodexHomePath() &&
    system.trim()
    ? withCredentialStore(system, configuredCredentialStore(runtime ?? ''))
    : system
}
