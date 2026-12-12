import { isRoutingTask } from '../../../shared/agent-accounts/model-routing-policy'
import { prepareCapacityCodexHome, type CapacityCodexHomes } from './capacity-codex-home'
import { join } from 'node:path'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHomePath } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { accountCapacity, hasAccountReserve } from '../../../shared/agent-accounts/account-capacity'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { capacitySystemAccount } from './capacity-system-account'
import { normalizeProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { RuntimeAccountServices } from '../../runtime/agent-session/environment/runtime-account-services'
import { canonicalPath, hasClaudeNonSubscriptionSettingsEnv } from './account-recovery-history'
import { claudeRecoveryLogin, hasCodexSubscription } from './next-account-sign-in'
import {
  hostCooldownAccountKey,
  latestAccountReading,
  recoveryModelWindow
} from './next-account-usage'

export type CapacityRoutingSettings = Partial<
  Pick<
    GlobalSettings,
    | 'accountCapacityRouting'
    | 'accountCapacityGemini'
    | 'accountBudgets'
    | 'providerAccountOrder'
    | 'pausedAccounts'
    | 'accountCooldowns'
    | 'claudeManagedAccounts'
    | 'codexManagedAccounts'
    | 'codexShareHistoryAcrossAccounts'
  >
>

export function capacityRoutingEnabled(
  settings: CapacityRoutingSettings,
  provider: string
): boolean {
  return (
    settings.accountCapacityRouting === true &&
    ((provider === 'gemini' && settings.accountCapacityGemini === true) ||
      ((provider === 'claude' || provider === 'codex') &&
        Object.keys(settings.accountBudgets?.[provider] ?? {}).length > 0))
  )
}

export const CAPACITY_UNAVAILABLE =
  'No account has verified capacity above its reserve. Refresh usage or adjust reserves in Settings → Accounts, then retry.'

export type CapacityAccountServices = {
  rateLimits: Pick<RuntimeAccountServices['rateLimits'], 'cachedAccountUsage'>
  codexAccounts: {
    runtimeHomeService: CapacityCodexHomes
  }
}

/** Select an isolated account home without changing the user's default account. */
export async function resolveCapacityAccount(input: {
  services: CapacityAccountServices
  settings: CapacityRoutingSettings
  provider: 'claude' | 'codex'
  record?: AgentSessionRecord
  prepare: boolean
  assertCurrent: () => void
}) {
  const { services, settings, provider, record } = input
  if (record?.location.wslDistro) {
    throw new Error('Capacity routing requires accounts managed by this execution host.')
  }
  const now = Date.now()
  const roster: readonly (ClaudeManagedAccount | CodexManagedAccount)[] | undefined =
    provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
  const ordered = [
    ...normalizeProviderAccountOrder(roster ?? [], settings.providerAccountOrder?.[provider])
  ]
  const paused = readPausedAccountIds(settings, provider)
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  if (provider === 'claude' && !router) {
    throw new Error('Claude account routing is unavailable on this host.')
  }
  const login = router && claudeRecoveryLogin(router, {})
  const systemId = HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
  const systemBudget = settings.accountBudgets?.[provider]?.[systemId]
  if (systemBudget) {
    const system = await capacitySystemAccount(provider, router)
    if (system) {
      if (hasAccountReserve(systemBudget, now)) {
        ordered.push(system)
      } else {
        ordered.unshift(system)
      }
    }
  }
  const modelWindow =
    record?.options?.model && !isRoutingTask(record.options.routingTask)
      ? recoveryModelWindow([{ record }])
      : 'fableWeekly'
  for (const account of ordered) {
    if (paused.has(account.id)) {
      continue
    }
    if ('managedAuthRuntime' in account && account.managedAuthRuntime === 'wsl') {
      continue
    }
    if (
      'managedHomePath' in account &&
      (account.managedHomeRuntime === 'wsl' || parseWslUncPath(account.managedHomePath))
    ) {
      continue
    }
    const system = account.id === systemId
    const claudeLogin =
      provider === 'claude' && system && router
        ? { home: router.systemDefaultHome(), covered: true, checkLogin: undefined }
        : provider === 'claude' && login && 'managedAuthPath' in account
          ? await login(account)
          : null
    const covered = system || claudeLogin?.covered === true
    const key = hostCooldownAccountKey(provider, account.id, covered)
    if ((settings.accountCooldowns?.[provider]?.[key] ?? 0) > now) {
      continue
    }
    const budget =
      settings.accountBudgets?.[provider]?.[key] ??
      settings.accountBudgets?.[provider]?.[account.id]
    const reading = latestAccountReading(
      services.rateLimits.cachedAccountUsage(provider),
      covered ? null : account.id
    )
    if (accountCapacity(reading, budget, now, modelWindow).status !== 'available') {
      continue
    }
    let home: string
    if (claudeLogin) {
      if (!system && !(await claudeLogin.checkLogin?.())) {
        continue
      }
      home = claudeLogin.home
      if (await hasClaudeNonSubscriptionSettingsEnv(home)) {
        continue
      }
    } else if ('managedHomePath' in account) {
      if (system) {
        home = account.managedHomePath
      } else {
        if (!(await hasCodexSubscription(account))) {
          continue
        }
        const resolved =
          await services.codexAccounts.runtimeHomeService.resolveCodexManagedAccountHomeForInactiveFetch(
            account
          )
        if (resolved.kind !== 'ready') {
          continue
        }
        home = resolved.homePath
      }
    } else {
      continue
    }
    const previous =
      record &&
      agentSessionAccountHomePath(record.launchedAccount?.accountHome ?? record.accountHome)
    if (
      previous &&
      record.providerHandleChain.length > 0 &&
      previous !== home &&
      provider === 'claude'
    ) {
      const source = await canonicalPath(join(previous, 'projects'))
      if (!source || source !== (await canonicalPath(join(home, 'projects')))) {
        continue
      }
    }
    if (
      previous &&
      record.providerHandleChain.length > 0 &&
      previous !== home &&
      provider === 'codex' &&
      settings.codexShareHistoryAcrossAccounts !== true
    ) {
      continue
    }
    input.assertCurrent()
    if (input.prepare) {
      if (router && !covered) {
        home = await router.prepareAccount(account.id)
      }
      if (provider === 'codex' && !system && 'managedHomePath' in account) {
        home = await prepareCapacityCodexHome(services.codexAccounts.runtimeHomeService, account)
      }
    }
    input.assertCurrent()
    const fresh = latestAccountReading(
      services.rateLimits.cachedAccountUsage(provider),
      covered ? null : account.id
    )
    if (accountCapacity(fresh, budget, Date.now(), modelWindow).status !== 'available') {
      continue
    }
    return { variable: provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME', path: home }
  }
  throw new AgentSessionPreSpawnError(new Error(CAPACITY_UNAVAILABLE), {
    reason: 'accountCapacityUnavailable'
  })
}
