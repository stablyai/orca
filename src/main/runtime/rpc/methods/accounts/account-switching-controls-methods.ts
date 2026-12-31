import {
  GetAccountSoftUsageCapsParams,
  SetAccountPausedParams,
  SetAccountSoftUsageCapParams
} from '#shared/rpc-contract/accounts/accounts-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { normalizePausedAccounts } from '#shared/settings/paused-accounts'
import {
  isSoftUsageCapProvider,
  normalizeSoftUsageCaps,
  readAccountSoftUsageCap,
  withAccountSoftUsageCap,
  type AccountSoftUsageCap
} from '#shared/settings/soft-usage-caps'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../core'

function assertAccountControlCallerAllowed(
  context: Pick<RpcContext, 'clientKind' | 'caller' | 'plugin'>
): void {
  if (
    context.clientKind === 'mobile' ||
    context.plugin ||
    (context.caller?.kind === 'paired-device' && context.caller.agent === true)
  ) {
    throw new InvalidArgumentError(
      'Change account switching controls from Orca Settings on desktop or the local Orca CLI.'
    )
  }
}

export const ACCOUNT_SWITCHING_CONTROL_METHODS = [
  defineMethod({
    name: 'accounts.getSoftUsageCaps',
    ...notShared('workspace'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: GetAccountSoftUsageCapsParams,
    handler: (params, { runtime }): RpcResultByMethod['accounts.getSoftUsageCaps'] => {
      const settings = runtime.parts.host.requireStore().getSettings()
      const allCaps = normalizeSoftUsageCaps(settings.softUsageCaps)
      const allPaused = normalizePausedAccounts(settings.pausedAccounts)
      if (!params.provider) {
        return { softUsageCaps: allCaps, pausedAccounts: allPaused }
      }
      const providerCaps = isSoftUsageCapProvider(params.provider)
        ? allCaps[params.provider]
        : undefined
      const providerPaused = allPaused[params.provider]
      return {
        softUsageCaps: providerCaps ? { [params.provider]: providerCaps } : {},
        pausedAccounts: providerPaused ? { [params.provider]: providerPaused } : {}
      }
    }
  }),
  defineMethod({
    name: 'accounts.setSoftUsageCap',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: SetAccountSoftUsageCapParams,
    handler: (params, context): RpcResultByMethod['accounts.setSoftUsageCap'] => {
      assertAccountControlCallerAllowed(context)
      const { provider, accountId, sessionPercent, weeklyPercent, clear } = params
      if (accountId === 'system') {
        throw new InvalidArgumentError('Soft usage caps apply only to saved managed accounts.')
      }
      if (clear && (sessionPercent !== undefined || weeklyPercent !== undefined)) {
        throw new InvalidArgumentError('Cannot combine clear with sessionPercent or weeklyPercent.')
      }
      if (!clear && sessionPercent === undefined && weeklyPercent === undefined) {
        throw new InvalidArgumentError(
          'Specify sessionPercent, weeklyPercent, or clear to update a soft usage cap.'
        )
      }
      const store = context.runtime.parts.host.requireStore()
      if (!store.updateSettings) {
        throw new InvalidArgumentError('Host settings store is unavailable for writing.')
      }
      const currentSettings = store.getSettings()
      const existing = readAccountSoftUsageCap(currentSettings, provider, accountId)
      let nextCap: AccountSoftUsageCap | null
      if (clear) {
        nextCap = null
      } else {
        const nextSession = sessionPercent === undefined ? existing?.sessionPercent : sessionPercent
        const nextWeekly = weeklyPercent === undefined ? existing?.weeklyPercent : weeklyPercent
        nextCap = {
          ...(nextSession != null ? { sessionPercent: nextSession } : {}),
          ...(nextWeekly != null ? { weeklyPercent: nextWeekly } : {})
        }
        if (nextCap.sessionPercent === undefined && nextCap.weeklyPercent === undefined) {
          nextCap = null
        }
      }
      const nextProviderCaps = withAccountSoftUsageCap(
        currentSettings.softUsageCaps?.[provider],
        accountId,
        nextCap
      )
      store.updateSettings(
        { softUsageCaps: { [provider]: nextProviderCaps } },
        { notifyListeners: true }
      )
      const updatedSettings = store.getSettings()
      return {
        provider,
        accountId,
        cap: readAccountSoftUsageCap(updatedSettings, provider, accountId) ?? null,
        softUsageCaps: normalizeSoftUsageCaps(updatedSettings.softUsageCaps)
      }
    }
  }),
  defineMethod({
    name: 'accounts.setPaused',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: SetAccountPausedParams,
    handler: (params, context): RpcResultByMethod['accounts.setPaused'] => {
      assertAccountControlCallerAllowed(context)
      const { provider, accountId, paused } = params
      if (accountId === 'system') {
        throw new InvalidArgumentError('System credentials cannot be paused.')
      }
      const store = context.runtime.parts.host.requireStore()
      if (!store.updateSettings) {
        throw new InvalidArgumentError('Host settings store is unavailable for writing.')
      }
      const current = store.getSettings().pausedAccounts?.[provider] ?? []
      const nextIds = paused
        ? [...new Set([...current, accountId])]
        : current.filter((id) => id !== accountId)
      store.updateSettings({ pausedAccounts: { [provider]: nextIds } }, { notifyListeners: true })
      const pausedAccounts = normalizePausedAccounts(store.getSettings().pausedAccounts)
      return {
        provider,
        accountId,
        paused: pausedAccounts[provider]?.includes(accountId) === true,
        pausedAccounts
      }
    }
  })
]
