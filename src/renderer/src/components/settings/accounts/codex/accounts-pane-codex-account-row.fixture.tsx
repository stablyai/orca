import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { translate } from '@/i18n/i18n'
import type { CodexRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { indexAccountUsageObservations } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { renderCodexAccountRow } from './accounts-pane-codex-account-row'
import { renderCodexSystemDefaultButton } from './accounts-pane-codex-system-default'

const day = Date.UTC(2026, 10, 20)
const futureReset = Date.UTC(2099, 0, 1)
const accounts: CodexRateLimitAccountsState['accounts'] = [
  {
    id: 'work',
    email: 'work@example.com',
    createdAt: day,
    updatedAt: day,
    lastAuthenticatedAt: day
  },
  {
    id: 'ops',
    email: 'ops@example.com',
    createdAt: day,
    updatedAt: day,
    lastAuthenticatedAt: day
  },
  {
    id: 'personal',
    email: 'personal@example.com',
    displayName: 'Personal',
    createdAt: day,
    updatedAt: day,
    lastAuthenticatedAt: day
  }
]

function codexReading(accountId: string, usedPercent: number, credits = 0): ProviderRateLimits {
  return {
    provider: 'codex',
    planType: accountId === 'ops' ? 'plus' : 'pro',
    session: {
      usedPercent,
      windowMinutes: 300,
      resetsAt: futureReset,
      resetDescription: null
    },
    weekly: {
      usedPercent: Math.min(usedPercent, 48),
      windowMinutes: 10080,
      resetsAt: futureReset,
      resetDescription: null
    },
    updatedAt: day,
    error: null,
    status: 'ok',
    ...(credits > 0
      ? { rateLimitResetCredits: { availableCount: credits, nextExpiresAt: null } }
      : {}),
    usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
  }
}

const seededUsage = indexAccountUsageObservations(codexReading('work', 100, 2), [
  { accountId: 'ops', rateLimits: codexReading('ops', 100, 1) },
  { accountId: 'personal', rateLimits: codexReading('personal', 23) }
])

function model(
  signInStale: boolean,
  resetOverrides?: Partial<{ canRedeem: boolean; isRedeeming: boolean; failed: boolean }>
): AccountsPaneSectionModel {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fixture model with only the fields the rows read.
  return {
    accountOwner: { kind: 'local' },
    accountRuntime: { runtime: 'host', wslDistro: null, label: 'macOS' },
    accountRuntimeSentenceLabel: 'macOS',
    accountRuntimeUnavailable: false,
    accountVisibilityOptions: { remoteOwner: false },
    activeCodexAccountId: 'work',
    codexAccountUsage: signInStale ? new Map() : seededUsage,
    codexAccounts: { accounts, activeAccountId: 'work' },
    codexAction: 'idle',
    codexRateLimits: signInStale
      ? {
          provider: 'codex',
          session: null,
          weekly: null,
          updatedAt: day,
          status: 'error',
          error: 'Your access token could not be refreshed'
        }
      : null,
    codexRateLimitTarget: { runtime: 'host', wslDistro: null },
    isRemoteAccountScope: false,
    renameAccount: async () => {},
    renameTarget: null,
    renamingAccountKeys: new Set<string>(),
    runCodexAccountAction: async () => {},
    setRemoveCodexTarget: () => {},
    setRenameTarget: () => {},
    systemCodexActive: false,
    systemCodexMissingSignIn: false,
    systemCodexNeedsSignIn: false,
    visibleCodexAccounts: accounts,
    usageActions: {
      refreshingClaude: false,
      refreshingCodex: false,
      refreshClaude: () => {},
      refreshCodex: () => {},
      codexReset: {
        canRedeem: true,
        creditCount: 2,
        isRedeeming: false,
        failed: false,
        onReset: () => {},
        ...resetOverrides
      }
    }
  } as unknown as AccountsPaneSectionModel
}

function rows(
  signInStale: boolean,
  resetOverrides?: Partial<{ canRedeem: boolean; isRedeeming: boolean; failed: boolean }>
): React.JSX.Element {
  const view = model(signInStale, resetOverrides)
  return (
    <div className="bg-background p-6">
      <SettingsGroup title="Codex">
        <div data-settings-row="" className="space-y-2 py-3">
          {renderCodexSystemDefaultButton(view, translate)}
          {accounts.map((account) => renderCodexAccountRow(account, view))}
        </div>
      </SettingsGroup>
    </div>
  )
}

export const savedAccounts = defineFixture({ width: 720, render: () => rows(false) })

export const resetRetry = defineFixture({
  width: 720,
  render: () => rows(false, { failed: true })
})

export const activeNeedsReauth = defineFixture({ width: 720, render: () => rows(true) })

const pausedFixtureAccounts: CodexRateLimitAccountsState['accounts'] = [
  {
    id: 'primary',
    email: 'Work account',
    createdAt: day,
    updatedAt: day,
    lastAuthenticatedAt: day
  },
  {
    id: 'backup',
    email: 'Weekend backup',
    createdAt: day,
    updatedAt: day,
    lastAuthenticatedAt: day
  },
  {
    id: 'personal',
    email: 'Side projects',
    displayName: 'Personal',
    createdAt: day,
    updatedAt: day,
    lastAuthenticatedAt: day
  }
]

const pausedFixtureUsage = indexAccountUsageObservations(codexReading('primary', 35), [
  { accountId: 'backup', rateLimits: codexReading('backup', 62) },
  { accountId: 'personal', rateLimits: codexReading('personal', 18) }
])

export const automaticSwitchingSystemDefault = defineFixture({
  width: 720,
  render: () => (
    <div className="bg-background p-6">
      <SettingsGroup title="Codex">
        <div data-settings-row="" className="space-y-2 py-3">
          {[false, true].map((systemCodexActive) => (
            <div key={String(systemCodexActive)}>
              {renderCodexSystemDefaultButton(
                {
                  ...model(false),
                  systemCodexActive,
                  pausedAccounts: { isPaused: () => false, toggle: () => {} }
                },
                translate
              )}
            </div>
          ))}
        </div>
      </SettingsGroup>
    </div>
  )
})

export const pausedAccount = defineFixture({
  width: 720,
  render: () => {
    const view: AccountsPaneSectionModel = {
      ...model(false),
      activeCodexAccountId: 'primary',
      codexAccountUsage: pausedFixtureUsage,
      codexAccounts: { accounts: pausedFixtureAccounts, activeAccountId: 'primary' },
      visibleCodexAccounts: pausedFixtureAccounts,
      pausedAccounts: {
        isPaused: (provider, id) => provider === 'codex' && id === 'backup',
        toggle: () => {}
      }
    }
    return (
      <div className="bg-background p-6">
        <SettingsGroup title="Codex">
          <div data-settings-row="" className="space-y-2 py-3">
            {pausedFixtureAccounts.map((account) => renderCodexAccountRow(account, view))}
          </div>
        </SettingsGroup>
      </div>
    )
  }
})
