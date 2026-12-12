import { ModelRoutingPolicySection } from './ModelRoutingPolicySection'
import { AccountCapacityDashboard, type CapacityDashboardRow } from './AccountCapacityDashboard'
import { GeminiCapacityRoutingOption } from './GeminiCapacityRoutingOption'
import { useServerSettingValue, type HostSettingsReply } from '../host-scope/use-host-setting'
import { useTranslate } from '@/i18n/use-translate'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting
} from '../../../../../shared/settings/host-owned-settings'
import { getObservedAccountUsage } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../../shared/agent-accounts/host-system-default-usage'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

const readBudgets = (settings: HostSettingsReply) =>
  hostAcceptsSettingWrite(settings, 'accountBudgets') &&
  hostAcceptsSettingWrite(settings, 'accountCapacityRouting')
    ? {
        budgets: readHostOwnedSetting(settings, 'accountBudgets'),
        routing: readHostOwnedSetting(settings, 'accountCapacityRouting')
      }
    : undefined

export function AccountCapacitySection({
  model,
  environmentId
}: {
  model: AccountsPaneSectionModel
  environmentId: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const remote = useServerSettingValue({
    environmentId,
    read: readBudgets,
    updateFailedMessage: t('accounts.capacity.saveFailed', 'Could not save reserve')
  })
  if (
    model.accountRuntime.runtime !== 'host' ||
    (environmentId && remote.setting.state !== 'ready')
  ) {
    return null
  }
  const budgets =
    environmentId && remote.setting.state === 'ready'
      ? remote.setting.value.budgets
      : model.settings.accountBudgets
  const rows: CapacityDashboardRow[] = []
  for (const provider of ['claude', 'codex'] as const) {
    const observations = provider === 'claude' ? model.claudeAccountUsage : model.codexAccountUsage
    const accounts =
      provider === 'claude' ? model.visibleClaudeAccounts : model.visibleCodexAccounts
    for (const account of accounts) {
      const covered = 'runsOnSystemDefault' in account && account.runsOnSystemDefault
      const id = covered ? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider] : account.id
      if (rows.some((row) => row.provider === provider && row.id === id)) {
        continue
      }
      rows.push({
        id,
        provider,
        name: account.displayName ?? account.email,
        budget: budgets?.[provider]?.[id],
        reading:
          getObservedAccountUsage(observations, {
            accountId: covered ? null : account.id,
            runtime: 'host',
            wslDistro: null
          }) ?? null
      })
    }
    const email =
      provider === 'claude'
        ? model.claudeAccounts.systemDefaultEmail
        : model.codexAccounts.systemDefault?.email
    const id = HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
    if (email && !rows.some((row) => row.provider === provider && row.id === id)) {
      rows.push({
        id,
        provider,
        name: t('accounts.capacity.system', '{{email}} (System default)', { email }),
        budget: budgets?.[provider]?.[id],
        reading:
          getObservedAccountUsage(observations, {
            accountId: null,
            runtime: 'host',
            wslDistro: null
          }) ?? null
      })
    }
  }
  return (
    <div className="space-y-3">
      <AccountCapacityDashboard
        rows={rows}
        routingEnabled={
          environmentId && remote.setting.state === 'ready'
            ? remote.setting.value.routing
            : model.settings.accountCapacityRouting
        }
        setRouting={async (enabled) => {
          const patch = { accountCapacityRouting: enabled }
          await (environmentId
            ? remote.update(patch, { budgets: budgets ?? {}, routing: enabled })
            : model.updateSettingsOrThrow(patch))
        }}
        save={async (row, budget) => {
          const patch = { accountBudgets: { [row.provider]: { [row.id]: budget } } }
          await (environmentId
            ? remote.update(patch, {
                routing: remote.setting.state === 'ready' && remote.setting.value.routing,
                budgets: {
                  ...budgets,
                  [row.provider]: { ...budgets?.[row.provider], [row.id]: budget }
                }
              })
            : model.updateSettingsOrThrow(patch))
        }}
      />
      <GeminiCapacityRoutingOption model={model} environmentId={environmentId} />
      <ModelRoutingPolicySection model={model} environmentId={environmentId} />
    </div>
  )
}
