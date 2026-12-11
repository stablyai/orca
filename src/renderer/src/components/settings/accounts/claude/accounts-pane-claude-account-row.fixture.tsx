import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { indexAccountUsageObservations } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { renderClaudeAccountRow } from './accounts-pane-claude-account-row'

const day = Date.UTC(2026, 10, 20)
const futureReset = Date.UTC(2099, 0, 1)
const accounts: ClaudeRateLimitAccountsState['accounts'] = [
  {
    id: 'work',
    email: 'work@example.com',
    authMethod: 'subscription-oauth',
    organizationName: 'Example Inc',
    createdAt: day,
    updatedAt: day,
    lastAuthenticatedAt: day
  },
  {
    id: 'personal',
    email: 'personal@example.com',
    displayName: 'Personal',
    authMethod: 'subscription-oauth',
    createdAt: day,
    updatedAt: day,
    lastAuthenticatedAt: day
  },
  {
    id: 'old',
    email: 'old@example.com',
    authMethod: 'unknown',
    createdAt: day,
    updatedAt: day,
    lastAuthenticatedAt: day,
    needsSignIn: true
  }
]

const limitedClaudeReading: ProviderRateLimits = {
  provider: 'claude',
  planType: 'max',
  session: {
    usedPercent: 100,
    windowMinutes: 300,
    resetsAt: futureReset,
    resetDescription: null
  },
  weekly: {
    usedPercent: 71,
    windowMinutes: 10080,
    resetsAt: futureReset,
    resetDescription: null
  },
  updatedAt: day,
  error: null,
  status: 'ok',
  usageMetadata: { readingAccount: { accountId: 'work', runtime: 'host', wslDistro: null } }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fixture model with only the fields the row reads.
const model = {
  accountOwner: { kind: 'local' },
  accountRuntime: { runtime: 'host', wslDistro: null, label: 'macOS' },
  accountRuntimeUnavailable: false,
  accountVisibilityOptions: { remoteOwner: false },
  claudeAccountUsage: indexAccountUsageObservations(limitedClaudeReading, []),
  claudeAccounts: { accounts, activeAccountId: 'work' },
  claudeAction: 'idle',
  isRemoteAccountScope: false,
  renameAccount: async () => {},
  renameTarget: null,
  renamingAccountKeys: new Set<string>(),
  runClaudeAccountAction: async () => {},
  setRemoveClaudeTarget: () => {},
  setRenameTarget: () => {},
  usageActions: {
    refreshingClaude: false,
    refreshingCodex: false,
    refreshClaude: () => {},
    refreshCodex: () => {}
  }
} as unknown as AccountsPaneSectionModel

// Claude's saved account rows: limited active row gets Refresh only (never Use reset); unchecked inactive row shows Not checked.
export const savedAccounts = defineFixture({
  width: 720,
  render: () => (
    <div className="bg-background p-6">
      <SettingsGroup title="Claude">
        <div data-settings-row="" className="space-y-2 py-3">
          {accounts.map((account) => renderClaudeAccountRow(account, model))}
        </div>
      </SettingsGroup>
    </div>
  )
})

// Two saved profiles for one account and organization: the older copy is flagged for removal.
const duplicateAccounts: ClaudeRateLimitAccountsState['accounts'] = [
  { ...accounts[0], organizationUuid: 'org-example' },
  { ...accounts[0], id: 'work-copy', organizationUuid: 'org-example', updatedAt: day - 1 }
]

export const duplicateSavedAccounts = defineFixture({
  width: 720,
  render: () => {
    const duplicateModel = {
      ...model,
      claudeAccounts: { accounts: duplicateAccounts, activeAccountId: 'work' }
    }
    return (
      <div className="bg-background p-6">
        <SettingsGroup title="Claude">
          <div data-settings-row="" className="space-y-2 py-3">
            {duplicateAccounts.map((account) => renderClaudeAccountRow(account, duplicateModel))}
          </div>
        </SettingsGroup>
      </div>
    )
  }
})
