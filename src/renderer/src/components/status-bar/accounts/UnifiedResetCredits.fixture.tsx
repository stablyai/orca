import { defineFixture } from '../../../component-fixtures/component-fixture'
import { translate } from '@/i18n/i18n'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import { indexAccountUsageObservations } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getClaudeResetOffers } from '../../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import { SettingsGroup } from '../../settings/section-layout/SettingsGroup'
import type { AccountsPaneSectionModel } from '../../settings/accounts/accounts-pane-types'
import { renderClaudeAccountRow } from '../../settings/accounts/claude/accounts-pane-claude-account-row'
import { renderCodexAccountRow } from '../../settings/accounts/codex/accounts-pane-codex-account-row'
import { formatResetCreditExpiry } from '../usage/provider-usage-labels'
import { ProviderPanel } from '../usage/provider-usage-panel'
import { USAGE_ROSTER_GRID_CLASS, UsageRow } from '../usage/UsageRosterRowSummary'
import { canOfferReset } from '../usage/usage-row-actions'
import { ProviderIdentityCard } from './ProviderIdentityCard'
import {
  CodexResetActionButton,
  CodexResetConfirmation,
  CodexResetCredits,
  type ResetCreditUnsupportedRuntime
} from './CodexResetCredits'
import * as claudeCopy from './claude-reset-copy'

const NOW = Date.now()
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const noop = (): void => {}
const asyncNoop = async (): Promise<void> => {}

function makeCodex(usedPercent: number, credits: number, wsl = false): ProviderRateLimits {
  return {
    provider: 'codex',
    planType: 'pro',
    session: { usedPercent, windowMinutes: 300, resetsAt: NOW + 2 * HOUR, resetDescription: null },
    weekly: {
      usedPercent: 41,
      windowMinutes: 10080,
      resetsAt: NOW + 3 * DAY,
      resetDescription: null
    },
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok',
    ...(credits > 0
      ? { rateLimitResetCredits: { availableCount: credits, nextExpiresAt: NOW + 13 * DAY } }
      : {}),
    usageMetadata: {
      readingAccount: {
        accountId: 'codex-active',
        runtime: wsl ? 'wsl' : 'host',
        wslDistro: wsl ? 'Ubuntu' : null
      }
    }
  }
}

function makeClaude(
  sessionPct: number,
  weeklyPct: number,
  grants: NonNullable<ProviderRateLimits['claudeResetGrants']>['grants']
): ProviderRateLimits {
  const total = grants.reduce((sum, g) => sum + g.resetsLeft, 0)
  const earliest = grants.reduce<number | null>(
    (min, g) => (g.endsAt !== null && (min === null || g.endsAt < min) ? g.endsAt : min),
    null
  )
  return {
    provider: 'claude',
    planType: 'max',
    session: {
      usedPercent: sessionPct,
      windowMinutes: 300,
      resetsAt: NOW + 2 * HOUR,
      resetDescription: null
    },
    weekly: {
      usedPercent: weeklyPct,
      windowMinutes: 10080,
      resetsAt: NOW + 4 * DAY,
      resetDescription: null
    },
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok',
    ...(total > 0
      ? { rateLimitResetCredits: { availableCount: total, nextExpiresAt: earliest } }
      : {}),
    ...(grants.length > 0 ? { claudeResetGrants: { exhausted: [], grants } } : {}),
    usageMetadata: {
      readingAccount: { accountId: 'claude-active', runtime: 'host', wslDistro: null }
    }
  }
}

function makeAntigravity(usedPercent: number, credits: number): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: { usedPercent, windowMinutes: 300, resetsAt: NOW + 3 * HOUR, resetDescription: null },
    weekly: {
      usedPercent: 55,
      windowMinutes: 10080,
      resetsAt: NOW + 5 * DAY,
      resetDescription: null
    },
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok',
    ...(credits > 0
      ? { rateLimitResetCredits: { availableCount: credits, nextExpiresAt: NOW + 8 * DAY } }
      : {})
  }
}

const baseAccount = (id: string, email: string) => ({
  id,
  email,
  createdAt: NOW,
  updatedAt: NOW,
  lastAuthenticatedAt: NOW
})
const claudeAccounts: ClaudeRateLimitAccountsState['accounts'] = [
  { ...baseAccount('claude-active', 'alice@example.test'), authMethod: 'subscription-oauth' },
  { ...baseAccount('claude-inactive', 'work@example.test'), authMethod: 'subscription-oauth' }
]
const codexAccounts: CodexRateLimitAccountsState['accounts'] = [
  baseAccount('codex-active', 'alice@example.test'),
  baseAccount('codex-inactive', 'work@example.test')
]

function buildSettingsModel(
  claudeReading: ProviderRateLimits,
  codexReading: ProviderRateLimits,
  opts: {
    claudeRedeeming?: boolean
    claudeFailed?: boolean
  } = {}
): AccountsPaneSectionModel {
  const claudeOffers = getClaudeResetOffers(claudeReading, NOW)
  const claudeCount = claudeReading.rateLimitResetCredits?.availableCount ?? 0
  const codexCount = codexReading.rateLimitResetCredits?.availableCount ?? 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture model with only row-read fields.
  return {
    accountOwner: { kind: 'local' },
    accountRuntime: { runtime: 'host', wslDistro: null, label: 'macOS' },
    accountRuntimeUnavailable: false,
    accountVisibilityOptions: { remoteOwner: false, ownerPlatform: 'darwin' },
    claudeAccountUsage: indexAccountUsageObservations(claudeReading, []),
    claudeAccounts: { accounts: claudeAccounts, activeAccountId: 'claude-active' },
    claudeAction: 'idle',
    codexAccountUsage: indexAccountUsageObservations(codexReading, []),
    codexAccounts: { accounts: codexAccounts, activeAccountId: 'codex-active' },
    codexAction: 'idle',
    activeCodexAccountId: 'codex-active',
    codexRateLimits: codexReading,
    codexRateLimitTarget: { runtime: 'host', wslDistro: null },
    isRemoteAccountScope: false,
    renamingAccountKeys: new Set<string>(),
    runClaudeAccountAction: asyncNoop,
    runCodexAccountAction: asyncNoop,
    setRemoveClaudeTarget: noop,
    setRemoveCodexTarget: noop,
    setRenameTarget: noop,
    usageActions: {
      refreshingClaude: false,
      refreshingCodex: false,
      refreshClaude: noop,
      refreshCodex: noop,
      claudeReset: {
        canRedeem: claudeOffers.length > 0,
        creditCount: claudeCount,
        isRedeeming: Boolean(opts.claudeRedeeming),
        redeemingAccountId: opts.claudeRedeeming || opts.claudeFailed ? 'claude-active' : null,
        failed: Boolean(opts.claudeFailed),
        tooltip: claudeCopy.formatClaudeResetTooltip(
          claudeOffers,
          claudeCount,
          Boolean(opts.claudeFailed),
          translate
        ),
        onReset: noop
      },
      codexReset: {
        canRedeem: canOfferReset(codexReading, { canRedeemReset: codexCount > 0 }),
        creditCount: codexCount,
        isRedeeming: false,
        redeemingAccountId: null,
        failed: false,
        onReset: noop
      }
    }
  } as unknown as AccountsPaneSectionModel
}

function renderRowPreview(
  p: ProviderRateLimits,
  opts: {
    isRedeeming?: boolean
    failed?: boolean
    unsupported?: ResetCreditUnsupportedRuntime
  } = {}
): React.JSX.Element {
  const count = p.rateLimitResetCredits?.availableCount ?? 0
  const canShow =
    !opts.unsupported &&
    (Boolean(opts.isRedeeming) ||
      Boolean(opts.failed) ||
      canOfferReset(p, { canRedeemReset: count > 0 }))
  const action = canShow ? (
    <CodexResetActionButton
      resetCreditCount={count}
      isRedeemingReset={Boolean(opts.isRedeeming)}
      resetFailed={Boolean(opts.failed)}
      onReset={noop}
    />
  ) : null
  return (
    <div className={USAGE_ROSTER_GRID_CLASS}>
      <div className="px-3.5">
        <UsageRow
          p={p}
          display="used"
          state={{ kind: 'usage', statusLabel: '', detail: null, note: null }}
          showSignInAction={false}
          now={NOW}
          action={action}
        />
      </div>
    </div>
  )
}

function renderCardPreview(
  p: ProviderRateLimits,
  opts: {
    isRedeeming?: boolean
    failed?: boolean
    unsupported?: ResetCreditUnsupportedRuntime
  } = {}
): React.JSX.Element {
  const count = p.rateLimitResetCredits?.availableCount ?? 0
  const canShow =
    !opts.unsupported &&
    (Boolean(opts.isRedeeming) ||
      Boolean(opts.failed) ||
      canOfferReset(p, { canRedeemReset: count > 0 }))
  const footer =
    count > 0 ? (
      <CodexResetCredits
        unsupportedRuntime={opts.unsupported}
        resetCreditCount={count}
        resetCreditExpiry={formatResetCreditExpiry(p.rateLimitResetCredits?.nextExpiresAt, count)}
        canRedeemReset={canShow}
        isRedeemingReset={Boolean(opts.isRedeeming)}
        resetFailed={Boolean(opts.failed)}
        onReset={noop}
      />
    ) : undefined
  return (
    <div className="w-[400px] rounded-lg border border-border bg-popover p-2.5">
      <ProviderIdentityCard
        p={p}
        accountLabel="alice@example.test"
        usagePercentageDisplay="used"
        footer={footer}
      />
    </div>
  )
}

export const heldUsageRemains = defineFixture({
  width: 860,
  render: () => {
    const codex = makeCodex(12, 2)
    const claude = makeClaude(38, 62, [
      { id: 'w1', kind: 'weekly', clears: ['seven_day'], resetsLeft: 1, endsAt: NOW + 11 * DAY }
    ])
    return (
      <div className="space-y-4 bg-background p-4">
        <div className="w-[440px] rounded-lg border border-border bg-popover py-1">
          {renderRowPreview(codex)}
          {renderRowPreview(claude)}
        </div>
        <div className="flex flex-wrap gap-4">
          {renderCardPreview(codex)}
          {renderCardPreview(claude)}
        </div>
      </div>
    )
  }
})

export const atLimitAllSurfaces = defineFixture({
  width: 860,
  render: () => {
    const codex = makeCodex(100, 2)
    const claude = makeClaude(100, 62, [
      { id: 's1', kind: 'session', clears: ['five_hour'], resetsLeft: 2, endsAt: NOW + 13 * DAY }
    ])
    const model = buildSettingsModel(claude, codex)
    return (
      <div className="space-y-4 bg-background p-4">
        <div className="w-[440px] rounded-lg border border-border bg-popover py-1">
          {renderRowPreview(codex)}
          {renderRowPreview(claude)}
        </div>
        <div className="flex flex-wrap gap-4">
          {renderCardPreview(codex)}
          {renderCardPreview(claude)}
        </div>
        <div className="space-y-3 rounded-lg border border-border bg-popover p-4">
          <SettingsGroup title="Claude">
            <div data-settings-row="" className="space-y-2 py-2">
              {claudeAccounts.map((account) => renderClaudeAccountRow(account, model))}
            </div>
          </SettingsGroup>
          <SettingsGroup title="Codex">
            <div data-settings-row="" className="space-y-2 py-2">
              {codexAccounts.map((account) => renderCodexAccountRow(account, model))}
            </div>
          </SettingsGroup>
        </div>
      </div>
    )
  }
})

export const redeemingAndFailed = defineFixture({
  width: 860,
  render: () => {
    const claude = makeClaude(100, 62, [
      { id: 's1', kind: 'session', clears: ['five_hour'], resetsLeft: 2, endsAt: NOW + 13 * DAY }
    ])
    return (
      <div className="space-y-4 bg-background p-4">
        <div className="w-[440px] rounded-lg border border-border bg-popover py-1">
          {renderRowPreview(claude, { isRedeeming: true })}
          {renderRowPreview(claude, { failed: true })}
        </div>
        <div className="flex flex-wrap gap-4">
          {renderCardPreview(claude, { isRedeeming: true })}
          {renderCardPreview(claude, { failed: true })}
        </div>
      </div>
    )
  }
})

export const cantClaimAndNoResets = defineFixture({
  width: 860,
  render: () => {
    const agy = makeAntigravity(100, 2)
    const wslCodex = makeCodex(100, 2, true)
    const emptyClaude = makeClaude(100, 62, [])
    return (
      <div className="space-y-4 bg-background p-4">
        <div className="w-[440px] rounded-lg border border-border bg-popover py-1">
          {renderRowPreview(agy, { unsupported: 'antigravity' })}
          {renderRowPreview(wslCodex, { unsupported: 'wsl' })}
          {renderRowPreview(emptyClaude)}
        </div>
        <div className="flex flex-wrap gap-4">
          {renderCardPreview(agy, { unsupported: 'antigravity' })}
          {renderCardPreview(wslCodex, { unsupported: 'wsl' })}
        </div>
        <div className="flex flex-wrap gap-4">
          <div className="w-[380px] rounded-lg border border-border bg-popover p-3">
            <ProviderPanel p={agy} />
          </div>
          <div className="w-[380px] rounded-lg border border-border bg-popover p-3">
            <ProviderPanel p={wslCodex} />
          </div>
        </div>
      </div>
    )
  }
})

export const confirmSeveralKinds = defineFixture({
  width: 520,
  render: () => (
    <div className="h-[360px] bg-background">
      <CodexResetConfirmation
        open
        onOpenChange={noop}
        skipFutureResetConfirm={false}
        onSkipChange={noop}
        isRedeemingReset={false}
        onConfirm={asyncNoop}
        title="Reset Claude limit?"
        description="This uses one weekly reset for alice@example.test and refills its weekly limit now."
        options={[
          { value: 'weekly', label: 'Weekly reset', detail: '1 left · use by Dec 18' },
          { value: 'full', label: 'Full reset', detail: '1 left · use by Jan 4' },
          { value: 'fable', label: 'Fable reset', detail: '1 left · use by Dec 22' }
        ]}
        selectedOption="weekly"
        onOptionChange={noop}
        showSkipConfirm={false}
      />
    </div>
  )
})
