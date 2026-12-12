import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { resolveGeminiCapacityHome } from './capacity-gemini-routing'
import type { RuntimeAccountServices } from '../../runtime/agent-session/environment/runtime-account-services'
import {
  type CapacityRoutingSettings,
  capacityRoutingEnabled,
  CAPACITY_UNAVAILABLE,
  resolveCapacityAccount
} from './capacity-account-routing'

export class CapacityRoutingController {
  private readonly refreshes = new Map<string, { at: number; promise: Promise<unknown> }>()

  async resolve(input: {
    services: RuntimeAccountServices | null
    settings: () => CapacityRoutingSettings
    provider: string
    record?: AgentSessionRecord
    prepare?: boolean
  }) {
    const { provider, services } = input
    const settings = input.settings()
    if (
      !capacityRoutingEnabled(settings, provider) ||
      (provider !== 'claude' && provider !== 'codex' && provider !== 'gemini')
    ) {
      return null
    }
    if (!services) {
      throw new Error('Capacity routing requires usage and account services on this host.')
    }
    const assertCurrent = () => {
      const current = input.settings()
      if (
        current.accountCapacityRouting !== settings.accountCapacityRouting ||
        current.accountCapacityGemini !== settings.accountCapacityGemini ||
        current.accountBudgets !== settings.accountBudgets ||
        current.providerAccountOrder !== settings.providerAccountOrder ||
        current.pausedAccounts !== settings.pausedAccounts ||
        current.accountCooldowns !== settings.accountCooldowns ||
        current.claudeManagedAccounts !== settings.claudeManagedAccounts ||
        current.codexManagedAccounts !== settings.codexManagedAccounts ||
        current.codexShareHistoryAcrossAccounts !== settings.codexShareHistoryAcrossAccounts
      ) {
        throw new Error('Account settings changed during capacity selection. Retry the turn.')
      }
    }
    const resolve = () =>
      provider === 'gemini'
        ? resolveGeminiCapacityHome(services, input.record, assertCurrent)
        : resolveCapacityAccount({
            services,
            settings,
            provider,
            ...(input.record ? { record: input.record } : {}),
            prepare: input.prepare === true,
            assertCurrent
          })
    try {
      return await resolve()
    } catch (error) {
      if (!(error instanceof Error) || error.message !== CAPACITY_UNAVAILABLE) {
        throw error
      }
    }
    let refresh = this.refreshes.get(provider)
    if (!refresh || Date.now() - refresh.at > 60_000) {
      refresh = {
        at: Date.now(),
        promise: Promise.allSettled([
          services.rateLimits.refresh(),
          provider === 'gemini'
            ? Promise.resolve()
            : provider === 'claude'
              ? services.rateLimits.fetchInactiveClaudeAccountsOnOpen(false, true)
              : services.rateLimits.fetchInactiveCodexAccountsOnOpen(true)
        ])
      }
      this.refreshes.set(provider, refresh)
    }
    await refresh.promise
    assertCurrent()
    return resolve()
  }
}
