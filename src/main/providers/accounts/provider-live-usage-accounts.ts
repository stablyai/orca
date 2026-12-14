import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../codex/configuration/homes/codex-home-paths'
import { isAbsolute, normalize } from 'node:path'
import type { UsageReadingAccount } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { isPendingManagedAccount } from '../../../shared/agent-accounts/pending-managed-account'

export type LiveUsageProvider = 'claude' | 'codex'
export type LiveUsageAccountResolver = (
  provider: LiveUsageProvider,
  home: string
) =>
  | { account: UsageReadingAccount; selectedOnHost: boolean; credentialRevision: number | string }
  | undefined

type IndexedAccount = { id: string | null; credentialRevision: number | string }

// Launches and the account services already know these homes. Do no filesystem work on receipt.
export function liveUsageHomeKey(home: string): string | undefined {
  const path = home.trim()
  return isAbsolute(path) && !parseWslUncPath(path)
    ? normalizeRuntimePathForComparison(normalize(path))
    : undefined
}

export function providerLiveUsageAccounts(
  readSettings: () => GlobalSettings
): LiveUsageAccountResolver {
  let settings: GlobalSettings | undefined
  let router: ReturnType<typeof getClaudeProfileRouter>
  const homes: Record<LiveUsageProvider, Map<string, IndexedAccount | undefined>> = {
    claude: new Map(),
    codex: new Map()
  }
  const selected: Record<LiveUsageProvider, string | null> = { claude: null, codex: null }
  const add = (
    provider: LiveUsageProvider,
    home: string,
    id: string | null,
    credentialRevision: number | string = 0
  ): void => {
    const key = liveUsageHomeKey(home)
    if (key) {
      const index = homes[provider]
      // A path shared by two rows cannot identify either login.
      index.set(key, index.has(key) ? undefined : { id, credentialRevision })
    }
  }
  return (provider, home) => {
    const current = readSettings()
    const currentRouter = getClaudeProfileRouter()
    if (settings !== current || router !== currentRouter) {
      if (
        router !== currentRouter ||
        settings?.claudeManagedAccounts !== current.claudeManagedAccounts
      ) {
        homes.claude.clear()
        if (currentRouter) {
          add('claude', currentRouter.systemDefaultHome(), null)
          for (const account of current.claudeManagedAccounts) {
            if (account.managedAuthRuntime !== 'wsl' && !isPendingManagedAccount(account)) {
              try {
                add(
                  'claude',
                  currentRouter.accountHome(account.id),
                  account.id,
                  JSON.stringify([
                    account.lastAuthenticatedAt,
                    account.email,
                    account.organizationUuid,
                    account.organizationName
                  ])
                )
              } catch {
                // An invalid legacy profile id must not block observations from other accounts.
              }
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
            !isPendingManagedAccount(account) &&
            liveUsageHomeKey(account.managedHomePath) !== shared
          ) {
            const revision = JSON.stringify([
              account.lastAuthenticatedAt,
              account.email,
              account.providerAccountId,
              account.workspaceAccountId
            ])
            add('codex', account.managedHomePath, account.id, revision)
          }
        }
      }
      selected.claude = normalizeClaudeRuntimeSelection(current).host
      selected.codex = normalizeCodexRuntimeSelection(current).host
      settings = current
      router = currentRouter
    }
    const key = liveUsageHomeKey(home)
    const indexed = key ? homes[provider].get(key) : undefined
    if (indexed) {
      return {
        account: { accountId: indexed.id, runtime: 'host', wslDistro: null },
        selectedOnHost: selected[provider] === indexed.id,
        credentialRevision: indexed.credentialRevision
      }
    }
    return undefined
  }
}
