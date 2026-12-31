import { View } from 'react-native'
import type { AccountsSnapshot } from './accounts-snapshot'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { useMobileTranslation } from '../i18n/use-mobile-translation'

export type ManagedDataProvider = 'opencode' | 'devin' | 'muse'

// Selection only; profiles are added and removed on desktop.
export function ManagedDataAccountSection({
  provider,
  snapshot,
  picked,
  switchBlocked,
  onSelect
}: {
  provider: ManagedDataProvider
  snapshot: AccountsSnapshot
  /** The profile tapped last, while it is being switched to; null is the default. */
  picked: string | null | undefined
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
  // The tapped profile takes the tick at once, and gives it back if the switch fails.
  const tickedId = picked === undefined ? state.activeAccountId : picked
  return (
    <View>
      <SectionHeader
        title={TUI_AGENT_DISPLAY_NAMES[provider]}
        icon={<MobileAgentIcon agentId={provider} size={14} />}
      />
      <ListGroup>
        {rows.map((row) => {
          const selected = tickedId === row.id
          return (
            <ListRow
              key={row.id ?? 'default'}
              title={row.title}
              subtitle={row.subtitle}
              selected={selected}
              onPress={switchBlocked || selected ? undefined : () => onSelect(provider, row.id)}
            />
          )
        })}
      </ListGroup>
    </View>
  )
}
