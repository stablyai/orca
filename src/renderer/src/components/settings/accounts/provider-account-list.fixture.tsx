import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import { indexAccountUsageObservations } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { renderClaudeAccountsSection } from './claude/accounts-pane-claude-section'
import { renderCodexAccountsSection } from './codex/accounts-pane-codex-section'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import type { ProviderAccountOrder } from '../../../../../shared/agent-accounts/provider-account-order'

const SAMPLE_ENTRIES = [
  {
    id: 'a1',
    email: 'kilo-eng@acme.dev',
    org: "kilo-eng@acme.dev's Organization",
    plan: 'Ultra'
  },
  {
    id: 'a2',
    email: 'india-eng@acme.dev',
    org: "india-eng@acme.dev's Organization",
    plan: 'Max'
  },
  {
    id: 'a3',
    email: 'prod-runner-long-pool-01+automation@engineering.example.org',
    org: 'Acme Prod Pool',
    plan: 'Ultra'
  },
  { id: 'a4', email: 'alpha-ops@acme.dev', org: 'Acme Core', plan: 'Pro' },
  { id: 'a5', email: 'bravo-ci@acme.dev', org: 'Acme CI', plan: 'Max' },
  { id: 'a6', email: 'charlie-ux@acme.dev', org: 'Design Systems', plan: 'Pro' },
  { id: 'a7', email: 'delta-infra@acme.dev', org: 'Infra Team', plan: 'Ultra' },
  { id: 'a8', email: 'echo-mobile@acme.dev', org: 'Mobile Eng', plan: 'Max' },
  { id: 'a9', email: 'foxtrot-qa@acme.dev', org: 'QA Lab', plan: 'Pro' },
  { id: 'a10', email: 'golf-prod@acme.dev', org: 'Acme Prod Pool', plan: 'Ultra' },
  { id: 'a11', email: 'hotel-staging@acme.dev', org: 'Staging Pool', plan: 'Max' },
  { id: 'a12', email: 'juliet-data@acme.dev', org: 'Data Eng', plan: 'Pro' },
  { id: 'a13', email: 'lima-sec@acme.dev', org: 'Security Review', plan: 'Max' },
  { id: 'a14', email: 'mike-cli@acme.dev', org: 'CLI Team', plan: 'Pro' },
  { id: 'a15', email: 'november-docs@acme.dev', org: 'DevRel', plan: 'Pro' },
  { id: 'a16', email: 'oscar-perf@acme.dev', org: 'Performance', plan: 'Ultra' },
  { id: 'a17', email: 'papa-build@acme.dev', org: 'Release Eng', plan: 'Max' },
  { id: 'a18', email: 'quebec-sync@acme.dev', org: 'Sync Pool', plan: 'Pro' },
  { id: 'a19', email: 'romeo-web@acme.dev', org: 'Web Client', plan: 'Max' },
  { id: 'a20', email: 'sierra-agent@acme.dev', org: 'Agent Pool', plan: 'Ultra' },
  { id: 'a21', email: 'tango-review@acme.dev', org: 'Code Review', plan: 'Max' },
  { id: 'a22', email: 'uniform-prod@acme.dev', org: 'Acme Prod Pool', plan: 'Ultra' },
  { id: 'a23', email: 'victor-test@acme.dev', org: 'Sandbox Pool', plan: 'Pro' },
  { id: 'a24', email: 'whiskey-edge@acme.dev', org: 'Edge Runtime', plan: 'Max' },
  { id: 'a25', email: 'zulu-archive@acme.dev', org: 'Archive Pool', plan: 'Pro' }
] as const

const BASE_TIMESTAMP = Date.UTC(2026, 10, 27, 19, 3, 0)

function makeClaudeAccounts(count: number): ClaudeRateLimitAccountsState['accounts'] {
  return SAMPLE_ENTRIES.slice(0, count).map((entry, index) => ({
    id: entry.id,
    email: entry.email,
    organizationName: entry.org,
    authMethod: 'subscription-oauth',
    managedAuthRuntime: 'host',
    createdAt: BASE_TIMESTAMP - index * 86_400_000,
    updatedAt: BASE_TIMESTAMP - index * 86_400_000,
    lastAuthenticatedAt: BASE_TIMESTAMP - index * 86_400_000
  }))
}

function makeCodexAccounts(count: number): CodexRateLimitAccountsState['accounts'] {
  return SAMPLE_ENTRIES.slice(0, count).map((entry, index) => ({
    id: entry.id,
    email: entry.email,
    accountId: `acct_${entry.id}`,
    planType: entry.plan.toLowerCase(),
    managedHomeRuntime: 'host',
    createdAt: BASE_TIMESTAMP - index * 86_400_000,
    updatedAt: BASE_TIMESTAMP - index * 86_400_000,
    lastAuthenticatedAt: BASE_TIMESTAMP - index * 86_400_000
  }))
}

function ProviderAccountsFixture({
  provider,
  count
}: {
  provider: 'claude' | 'codex'
  count: number
}): React.JSX.Element {
  const [activeId, setActiveId] = useState<string | null>(count > 0 ? 'a1' : null)
  const [order, setOrder] = useState<ProviderAccountOrder>({})
  const settings = getDefaultSettings('/fixture')
  const claudeList = provider === 'claude' ? makeClaudeAccounts(count) : []
  const codexList = provider === 'codex' ? makeCodexAccounts(count) : []
  const makeObservedUsage = (usageProvider: 'claude' | 'codex') =>
    indexAccountUsageObservations<ProviderRateLimits>(
      null,
      SAMPLE_ENTRIES.slice(0, count).map((entry) => ({
        accountId: entry.id,
        rateLimits: {
          provider: usageProvider,
          session: null,
          weekly: null,
          planType: entry.plan,
          updatedAt: BASE_TIMESTAMP,
          error: null,
          status: 'ok',
          usageMetadata: {
            readingAccount: { accountId: entry.id, runtime: 'host', wslDistro: null }
          }
        }
      }))
    )
  const claudeAccountUsage = makeObservedUsage('claude')
  const codexAccountUsage = makeObservedUsage('codex')
  const claudeAccounts: ClaudeRateLimitAccountsState = {
    accounts: claudeList,
    activeAccountId: provider === 'claude' ? activeId : null,
    systemDefaultEmail: 'alex-eng@acme.dev'
  }
  const codexAccounts: CodexRateLimitAccountsState = {
    accounts: codexList,
    activeAccountId: provider === 'codex' ? activeId : null,
    systemDefault: {
      hasAuth: true,
      authKind: 'oauth',
      email: 'alex-eng@acme.dev',
      providerAccountId: null,
      workspaceLabel: null
    }
  }

  const model: AccountsPaneSectionModel = {
    settings,
    accountOrder: {
      value: order,
      save: (accountProvider, ids) =>
        setOrder((previous) => ({ ...previous, [accountProvider]: ids }))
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
    remoteAccountScopeNotice: null,
    accountRuntime: { runtime: 'host', label: 'This device' },
    accountRuntimeSentenceLabel: 'this device',
    accountRuntimeUnavailable: false,
    accountVisibilityOptions: { remoteOwner: false, ownerPlatform: 'darwin' },
    claudeAccounts,
    claudeAction: 'idle',
    visibleClaudeAccounts: claudeList,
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
    visibleCodexAccounts: codexList,
    systemCodexActive: activeId === null,
    systemCodexNeedsSignIn: false,
    systemCodexMissingSignIn: false,
    systemCodexIdentity: codexAccounts.systemDefault,
    activeCodexAuthWarning: null,
    activeCodexAccountId: provider === 'codex' ? activeId : null,
    codexConfigSync: null,
    codexConfigSyncWarning: null,
    codexRateLimits: null,
    codexRateLimitTarget: { runtime: 'host', wslDistro: null },
    claudeAccountUsage,
    codexAccountUsage,
    setRemoveCodexTarget: () => {},
    runCodexAccountAction: async (action) => {
      if (action === 'select:system') {
        setActiveId(null)
      } else if (action.startsWith('select:')) {
        setActiveId(action.slice('select:'.length))
      }
    },
    recordOpenCodeSettingEdit: () => {}
  }

  return (
    <div className="settings-view-shell bg-background p-4 text-foreground">
      {provider === 'claude'
        ? renderClaudeAccountsSection(model)
        : renderCodexAccountsSection(model)}
    </div>
  )
}

export const claudeEmpty = defineFixture({
  width: 640,
  render: () => <ProviderAccountsFixture provider="claude" count={0} />
})

export const claudeOne = defineFixture({
  width: 640,
  render: () => <ProviderAccountsFixture provider="claude" count={1} />
})

export const claudeThree = defineFixture({
  width: 640,
  render: () => <ProviderAccountsFixture provider="claude" count={3} />
})

export const claudeMany = defineFixture({
  width: 640,
  render: () => <ProviderAccountsFixture provider="claude" count={25} />
})

export const claudeManyNarrow = defineFixture({
  width: 360,
  render: () => <ProviderAccountsFixture provider="claude" count={25} />
})

export const codexMany = defineFixture({
  width: 640,
  render: () => <ProviderAccountsFixture provider="codex" count={25} />
})

export const codexThree = defineFixture({
  width: 640,
  render: () => <ProviderAccountsFixture provider="codex" count={3} />
})

function ScopeSwitchFixture(): React.JSX.Element {
  const [scope, setScope] = useState<'local' | 'remote'>('local')
  const [empty, setEmpty] = useState(false)
  const settings = getDefaultSettings('/fixture')
  const baseAccounts = empty
    ? []
    : [
        {
          id: `${scope}-bare`,
          email: `${scope}-bare@acme.dev`,
          authMethod: 'subscription-oauth' as const,
          managedAuthRuntime: 'host' as const,
          createdAt: BASE_TIMESTAMP,
          updatedAt: BASE_TIMESTAMP,
          lastAuthenticatedAt: BASE_TIMESTAMP
        },
        ...makeClaudeAccounts(2).map((account) => ({
          ...account,
          id: `${scope}-${account.id}`
        }))
      ]
  const claudeAccounts: ClaudeRateLimitAccountsState = {
    accounts: baseAccounts,
    activeAccountId: baseAccounts[0]?.id ?? null,
    systemDefaultEmail: 'alex-eng@acme.dev'
  }
  const model: AccountsPaneSectionModel = {
    settings,
    accountOwner:
      scope === 'local' ? { kind: 'local' } : { kind: 'environment', environmentId: 'env-demo' },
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
    isRemoteAccountScope: scope === 'remote',
    remoteServerName: scope === 'remote' ? 'Demo server' : null,
    remoteAccountScopeNotice: null,
    accountRuntime: { runtime: 'host', label: scope === 'remote' ? 'Demo server' : 'This device' },
    accountRuntimeSentenceLabel: scope === 'remote' ? 'Demo server' : 'this device',
    accountRuntimeUnavailable: false,
    accountVisibilityOptions: { remoteOwner: scope === 'remote', ownerPlatform: 'darwin' },
    claudeAccounts,
    claudeAction: 'idle',
    visibleClaudeAccounts: baseAccounts,
    systemClaudeActive: false,
    setRemoveClaudeTarget: () => {},
    setRenameTarget: () => {},
    renameAccount: async () => {},
    renamingAccountKeys: new Set(),
    runClaudeAccountAction: async () => {},
    codexAccounts: { accounts: [], activeAccountId: null },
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
    claudeAccountUsage: new Map(),
    codexAccountUsage: new Map(),
    setRemoveCodexTarget: () => {},
    runCodexAccountAction: async () => {},
    recordOpenCodeSettingEdit: () => {}
  }

  return (
    <div className="settings-view-shell space-y-3 bg-background p-4 text-foreground">
      <div className="flex gap-2">
        <button
          type="button"
          data-test-toggle-scope=""
          onClick={() => setScope((prev) => (prev === 'local' ? 'remote' : 'local'))}
        >
          Scope: {scope}
        </button>
        <button type="button" data-test-toggle-empty="" onClick={() => setEmpty((prev) => !prev)}>
          Empty: {empty ? 'yes' : 'no'}
        </button>
      </div>
      {renderClaudeAccountsSection(model)}
    </div>
  )
}

export const claudeScopeSwitch = defineFixture({
  width: 640,
  render: () => <ScopeSwitchFixture />
})

export const claudeSystemDefaultExpired = defineFixture({
  width: 640,
  render: () => {
    const settings = getDefaultSettings('/fixture')
    const claudeAccounts: ClaudeRateLimitAccountsState = {
      accounts: [],
      activeAccountId: null,
      systemDefaultEmail: 'alex-eng@acme.dev',
      systemDefaultNeedsSignIn: 'expired'
    }
    const model: AccountsPaneSectionModel = {
      settings,
      accountOwner: { kind: 'local' },
      updateSettings: () => {},
      updateSettingsOrThrow: () => {},
      searchQuery: '',
      recordFeatureInteraction: () => {},
      wslSupportedPlatform: true,
      wslAvailable: true,
      wslDistros: ['Ubuntu'],
      wslCapabilitiesLoading: false,
      localAccountRuntime: { runtime: 'host', label: 'Windows' },
      localAccountRuntimeSentenceLabel: 'Windows',
      isRemoteAccountScope: false,
      remoteServerName: null,
      remoteAccountScopeNotice: null,
      accountRuntime: { runtime: 'host', label: 'Windows' },
      accountRuntimeSentenceLabel: 'Windows',
      accountRuntimeUnavailable: false,
      accountVisibilityOptions: { remoteOwner: false, ownerPlatform: 'win32' },
      claudeAccounts,
      claudeAction: 'idle',
      visibleClaudeAccounts: [],
      systemClaudeActive: true,
      setRemoveClaudeTarget: () => {},
      setRenameTarget: () => {},
      renameAccount: async () => {},
      renamingAccountKeys: new Set(),
      runClaudeAccountAction: async () => {},
      codexAccounts: { accounts: [], activeAccountId: null },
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
      claudeAccountUsage: new Map(),
      codexAccountUsage: new Map(),
      setRemoveCodexTarget: () => {},
      runCodexAccountAction: async () => {},
      recordOpenCodeSettingEdit: () => {}
    }
    return (
      <div className="settings-view-shell bg-background p-4 text-foreground">
        {renderClaudeAccountsSection(model)}
      </div>
    )
  }
})
