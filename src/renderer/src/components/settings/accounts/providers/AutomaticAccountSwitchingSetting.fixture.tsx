import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '#shared/agent-accounts/managed-account-types'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { ProviderAccountOrder } from '#shared/agent-accounts/provider-account-order'
import { SettingsSection } from '../../section-layout/SettingsSection'
import { SettingsSectionStack } from '../../section-layout/SettingsSectionStack'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { AutomaticAccountSwitchStrategy } from '#shared/settings/automatic-account-switching'
import { AccountSwitchingOrderSetting } from '../account-switching-order-setting'
import { renderClaudeAccountsSection } from '../claude/accounts-pane-claude-section'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { AutomaticAccountSwitchingSetting } from './AutomaticAccountSwitchingSetting'

const BASE_TIMESTAMP = Date.UTC(2026, 10, 27, 19, 3, 0)
const HOUR = 60 * 60_000
const NOW = Date.now()

function usageWindow(usedPercent: number, windowMinutes: number, resetHours: number) {
  // Half a minute of slack keeps the countdown on the same label while the picture is taken.
  const resetsAt = NOW + resetHours * HOUR + 30_000
  return { usedPercent, windowMinutes, resetsAt, resetDescription: null }
}

const SEEDED_CLAUDE_ACCOUNTS: ClaudeRateLimitAccountsState['accounts'] = [
  {
    id: 'a1',
    email: 'Primary account',
    displayName: 'Primary account',
    organizationName: 'Acme Core',
    authMethod: 'subscription-oauth',
    managedAuthRuntime: 'host',
    createdAt: BASE_TIMESTAMP,
    updatedAt: BASE_TIMESTAMP,
    lastAuthenticatedAt: BASE_TIMESTAMP
  },
  {
    id: 'a2',
    email: 'Backup account',
    displayName: 'Backup account',
    organizationName: 'Acme Team',
    authMethod: 'subscription-oauth',
    managedAuthRuntime: 'host',
    createdAt: BASE_TIMESTAMP - 86_400_000,
    updatedAt: BASE_TIMESTAMP - 86_400_000,
    lastAuthenticatedAt: BASE_TIMESTAMP - 86_400_000
  },
  {
    id: 'a3',
    email: 'Side projects',
    displayName: 'Side projects',
    organizationName: 'Acme Labs',
    authMethod: 'subscription-oauth',
    managedAuthRuntime: 'host',
    createdAt: BASE_TIMESTAMP - 2 * 86_400_000,
    updatedAt: BASE_TIMESTAMP - 2 * 86_400_000,
    lastAuthenticatedAt: BASE_TIMESTAMP - 2 * 86_400_000
  }
]

const SEEDED_USAGE = [
  { session: usageWindow(100, 300, 2), weekly: usageWindow(64, 10080, 76), planType: 'max_20x' },
  { session: usageWindow(0, 300, 5), weekly: usageWindow(12, 10080, 150), planType: 'max_20x' },
  { session: usageWindow(18, 300, 4), weekly: usageWindow(35, 10080, 31), planType: 'max_5x' }
]

function AccountsSwitchFixture({
  initialEnabled,
  initialStrategy = 'rotation'
}: {
  initialEnabled: boolean
  initialStrategy?: AutomaticAccountSwitchStrategy
}): React.JSX.Element {
  const [enabled, setEnabled] = useState(initialEnabled)
  const [strategy, setStrategy] = useState(initialStrategy)
  const [activeId, setActiveId] = useState<string | null>('a1')
  const [order, setOrder] = useState<ProviderAccountOrder>({ claude: ['a1', 'a2', 'a3'] })
  const settings = getDefaultSettings('/fixture')
  const claudeAccountUsage = indexAccountUsageObservations<ProviderRateLimits>(
    null,
    SEEDED_CLAUDE_ACCOUNTS.map((account, index) => ({
      accountId: account.id,
      rateLimits: {
        provider: 'claude',
        ...SEEDED_USAGE[index],
        updatedAt: NOW,
        error: null,
        status: 'ok',
        usageMetadata: {
          readingAccount: { accountId: account.id, runtime: 'host', wslDistro: null }
        }
      }
    }))
  )
  const claudeAccounts: ClaudeRateLimitAccountsState = {
    accounts: SEEDED_CLAUDE_ACCOUNTS,
    activeAccountId: activeId
  }
  const codexAccounts: CodexRateLimitAccountsState = {
    accounts: [],
    activeAccountId: null
  }
  const model: AccountsPaneSectionModel = {
    settings,
    accountOrder: {
      value: order,
      save: enabled
        ? (provider, ids) => setOrder((previous) => ({ ...previous, [provider]: ids }))
        : undefined
    },
    accountOwner: { kind: 'local' },
    updateSettings: () => {},
    updateSettingsOrThrow: () => {},
    searchQuery: '',
    recordFeatureInteraction: () => {},
    wslSupportedPlatform: false,
    wslAvailable: false,
    wslDistros: [],
    wslCapabilitiesLoading: false,
    localAccountRuntime: { runtime: 'host', label: 'This device' },
    localAccountRuntimeSentenceLabel: 'this device',
    isRemoteAccountScope: false,
    remoteServerName: null,
    accountRuntime: { runtime: 'host', label: 'This device' },
    accountRuntimeSentenceLabel: 'this device',
    accountRuntimeUnavailable: false,
    accountVisibilityOptions: { remoteOwner: false, ownerPlatform: 'darwin' },
    claudeAccounts,
    claudeAction: 'idle',
    visibleClaudeAccounts: SEEDED_CLAUDE_ACCOUNTS,
    systemClaudeActive: activeId === null,
    setRemoveClaudeTarget: () => {},
    setRenameTarget: () => {},
    renameAccount: async () => {},
    renamingAccountKeys: new Set(),
    runClaudeAccountAction: async (action) => {
      if (action === 'select:system') {
        setActiveId(null)
      } else if (action.startsWith('select:')) {
        setActiveId(action.slice('select:'.length))
      }
    },
    codexAccounts,
    codexAction: 'idle',
    visibleCodexAccounts: [],
    systemCodexActive: true,
    systemCodexNeedsSignIn: false,
    systemCodexMissingSignIn: false,
    systemCodexIdentity: undefined,
    activeCodexAuthWarning: null,
    activeCodexAccountId: null,
    codexConfigSync: null,
    codexConfigSyncWarning: null,
    codexRateLimits: null,
    codexRateLimitTarget: { runtime: 'host', wslDistro: null },
    claudeAccountUsage,
    codexAccountUsage: new Map(),
    setRemoveCodexTarget: () => {},
    runCodexAccountAction: async () => {},
    recordOpenCodeSettingEdit: () => {}
  }

  return (
    <div className="settings-view-shell bg-background p-8 text-foreground">
      <div className="@container/providers mx-auto max-w-[720px]">
        <SettingsSection
          id="accounts"
          title="AI provider accounts"
          description="Optional. Orca works with your existing provider logins; add accounts only if you want Orca to help switch between them."
          forceVisible
        >
          <SettingsSectionStack
            sections={[
              <SettingsGroup key="automatic-switch">
                <AutomaticAccountSwitchingSetting
                  rotates={() => true}
                  label="Switch accounts automatically"
                  switching={{
                    enabled,
                    save: async (on) => {
                      setEnabled(on)
                    }
                  }}
                />
                {enabled ? (
                  <AccountSwitchingOrderSetting value={strategy} onChange={setStrategy} />
                ) : null}
              </SettingsGroup>,
              renderClaudeAccountsSection(model)
            ]}
          />
        </SettingsSection>
      </div>
    </div>
  )
}

export const switchOff720 = defineFixture({
  width: 720,
  render: () => <AccountsSwitchFixture initialEnabled={false} />
})

export const switchOn720 = defineFixture({
  width: 720,
  render: () => <AccountsSwitchFixture initialEnabled />
})

export const switchOff1024 = defineFixture({
  width: 1024,
  render: () => <AccountsSwitchFixture initialEnabled={false} />
})

export const switchOn1024 = defineFixture({
  width: 1024,
  render: () => <AccountsSwitchFixture initialEnabled />
})

export const resetsFirst720 = defineFixture({
  width: 720,
  render: () => <AccountsSwitchFixture initialEnabled initialStrategy="resets-first" />
})

export const resetsFirst420 = defineFixture({
  width: 420,
  render: () => <AccountsSwitchFixture initialEnabled initialStrategy="resets-first" />
})
