import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../codex/configuration/homes/codex-home-paths'
import {
  liveUsageHomeKey,
  type LiveUsageAccountResolver,
  type LiveUsageProvider
} from '../../rate-limits/service/live-usage-account'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

export function providerLiveUsageAccounts(
  readSettings: () => GlobalSettings
): LiveUsageAccountResolver {
  let settings: GlobalSettings | undefined
  let router: ReturnType<typeof getClaudeProfileRouter>
  const homes: Record<LiveUsageProvider, Map<string, string | null | undefined>> = {
    claude: new Map(),
    codex: new Map()
  }
  const selected: Record<LiveUsageProvider, string | null> = { claude: null, codex: null }
  const add = (provider: LiveUsageProvider, home: string, id: string | null): void => {
    const key = liveUsageHomeKey(home)
    if (key) {
      const index = homes[provider]
      // A path shared by two rows cannot identify either login.
      index.set(key, index.has(key) ? undefined : id)
    }
  }
  return (provider, home) => {
    const key = liveUsageHomeKey(home)
    if (!key) {
      return undefined
    }
    const current = readSettings()
    const currentRouter = getClaudeProfileRouter()
    if (settings !== current || router !== currentRouter) {
      if (
        router !== currentRouter ||
        settings?.claudeManagedAccounts !== current.claudeManagedAccounts
      ) {
        homes.claude.clear()
        if (currentRouter) {
          for (const account of current.claudeManagedAccounts) {
            if (account.managedAuthRuntime !== 'wsl') {
              add('claude', currentRouter.accountHome(account.id), account.id)
            }
          }
        }
      }
      if (settings?.codexManagedAccounts !== current.codexManagedAccounts) {
        homes.codex.clear()
        add('codex', getSystemCodexHomePath(), null)
        const shared = liveUsageHomeKey(resolveOrcaManagedCodexHomePath())
        for (const account of current.codexManagedAccounts) {
          if (
            account.managedHomeRuntime !== 'wsl' &&
            liveUsageHomeKey(account.managedHomePath) !== shared
          ) {
            add('codex', account.managedHomePath, account.id)
          }
        }
      }
      selected.claude = normalizeClaudeRuntimeSelection(current).host
      selected.codex = normalizeCodexRuntimeSelection(current).host
      settings = current
      router = currentRouter
    }
    const accountId = homes[provider].get(key)
    return accountId === undefined
      ? undefined
      : {
          account: { accountId, runtime: 'host', wslDistro: null },
          selectedOnHost: selected[provider] === accountId
        }
  }
}
