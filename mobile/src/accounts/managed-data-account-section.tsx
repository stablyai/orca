import type { AccountsSnapshot } from './accounts-snapshot'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { Spinner } from '../ui/components/Progress'
import { AccountRow } from './account-row'
import { AccountsSection } from './accounts-section'

export type ManagedDataProvider = 'opencode' | 'devin'

export function managedDataBusyId(provider: ManagedDataProvider, accountId: string | null): string {
  return `data:${provider}:${accountId ?? 'default'}`
}

// Selection only; profiles are added and removed on desktop.
export function ManagedDataAccountSection({
  provider,
  snapshot,
  busyAccountId,
  switchBlocked,
  onSelect
}: {
  provider: ManagedDataProvider
  snapshot: AccountsSnapshot
  busyAccountId: string | null
  switchBlocked: boolean
  onSelect: (provider: ManagedDataProvider, accountId: string | null) => void
}) {
  const t = useMobileTranslation()
  const state = snapshot[provider]
  if (!state || state.accounts.length === 0) {
    return null
  }
  const rows = [
    {
      id: null,
      title: t('accounts.screen.default', 'System default'),
      subtitle: t('accounts.screen.agentLogin', "Use the agent's own login")
    },
    ...state.accounts.map((account) => ({
      id: account.id,
      title: account.label,
      subtitle:
        account.integrations.filter((integration) => integration.trim() !== '').join(', ') ||
        undefined
    }))
  ]
  return (
    <AccountsSection
      header={TUI_AGENT_DISPLAY_NAMES[provider]}
      logo={<MobileAgentIcon agentId={provider} size={16} />}
    >
      {rows.map((row) => {
        const selected = state.activeAccountId === row.id
        return (
          <AccountRow
            key={row.id ?? 'default'}
            title={row.title}
            subtitle={row.subtitle}
            accessory={
              busyAccountId === managedDataBusyId(provider, row.id) ? <Spinner /> : undefined
            }
            selected={selected}
            onPress={switchBlocked || selected ? undefined : () => onSelect(provider, row.id)}
          />
        )
      })}
    </AccountsSection>
  )
}
