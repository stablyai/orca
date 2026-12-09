import React, { useEffect, useMemo, useState } from 'react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../../store/index'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { LOCAL_USAGE_READINGS_HOST_ID } from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { getUsageWindowSections } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { callAntigravityAccounts } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { isUsageDialogTarget } from './ProviderDetailsMenu'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'
import { canOfferReset } from './usage-row-actions'
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
import { buildUsageDetailsSubmenuData } from './usage-details-readings-fallback'
import { useUsageDetailsChartState } from './UsageDetailsViewPicker'
import { UsageDetailsDialogHeader } from './UsageDetailsControls'
import { useResetCountdownClock } from './useResetCountdownClock'
import { hasUsageDetailsChart } from './usage-details-model'
import { resolveAntigravityTarget } from '../accounts/AntigravitySwitcherMenu'
import { getOwnerAccountRows } from '../accounts/owner-account-rows'
import { useProviderAccountList } from '../accounts/use-provider-account-list'
import {
  getClaudeAccountRosterSyncKey,
  getClaudeAccountSettings
} from '../accounts/provider-account-sync-key'
import {
  buildCodexStatusSwitchGroups,
  normalizeCodexStatusRuntimeTarget,
  resolveCodexStatusAccountState
} from '../accounts/status-bar-codex-accounts'
import {
  buildClaudeStatusSwitchGroups,
  getClaudeStatusRuntimeKey,
  normalizeClaudeStatusRuntimeTarget,
  resolveClaudeStatusAccountState
} from '../accounts/status-bar-claude-accounts'
import {
  getCodexStatusRuntimeKey,
  toCodexStatusRuntimeTarget
} from '../accounts/status-bar-runtime-targets'
import { CodexResetActionButton, CodexResetConfirmation } from '../accounts/CodexResetCredits'
import { useCodexResetAction } from '../accounts/use-codex-reset-action'
import { useClaudeResetSlots } from '../accounts/claude-reset-slots'

type ProviderId = ProviderRateLimits['provider']

const EMPTY_CODEX_ACCOUNTS = emptyCodexAccountsState()
const EMPTY_CLAUDE_ACCOUNTS = emptyClaudeAccountsState()
const EMPTY_CODEX_LIMITS: ProviderRateLimits = {
  provider: 'codex',
  status: 'idle',
  session: null,
  weekly: null,
  updatedAt: 0,
  error: null
}

export function UsageDetailsDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  providers,
  ownerUsage,
  display,
  canSignIn,
  onSignIn,
  onManageAccounts
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus: (event: Event) => void
  providers: readonly ProviderRateLimits[]
  ownerUsage: OwnerUsageRateLimits
  display: UsagePercentageDisplay
  canSignIn: (provider: ProviderId) => boolean
  onSignIn: (provider: ProviderId) => void
  onManageAccounts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const now = useResetCountdownClock(
    open
      ? providers.flatMap((provider) =>
          getUsageWindowSections(provider).map((section) => section.window?.resetsAt)
        )
      : []
  )
  const settings = useAppStore((s) => s.settings)
  const fetchInactiveCodex = useAppStore((s) => s.fetchInactiveCodexAccountUsage)
  const fetchInactiveClaude = useAppStore((s) => s.fetchInactiveClaudeAccountUsage)
  const codexSyncKey = useMemo(
    () =>
      !settings
        ? 'no-settings'
        : `${settings.activeCodexManagedAccountId ?? 'system'}:${JSON.stringify(settings.activeCodexManagedAccountIdsByRuntime ?? null)}:${settings.codexManagedAccounts.map((a) => `${a.id}:${a.updatedAt}`).join('|')}:${JSON.stringify(settings.managedAccountDisplayNames?.codex ?? null)}`,
    [settings]
  )
  const claudeSyncKey = useAppStore((s) => getClaudeAccountRosterSyncKey(s.settings))

  const owner = ownerUsage.owner
  const runtimeTarget = owner?.target ?? { kind: 'local' as const }
  const envId = runtimeTargetEnvironmentId(runtimeTarget)
  const wslHostDistro = owner?.wslHostDistro ?? null
  const antigravityTarget = owner ? resolveAntigravityTarget(owner, ownerUsage) : null
  const antigravityRuntime = antigravityTarget?.runtime ?? 'host'
  const antigravityDistro = antigravityTarget?.wslDistro ?? null
  const antigravityProvider = providers.find((provider) => provider.provider === 'antigravity')
  const streamedRoster = ownerUsage.rateLimits.antigravityAccounts
  const needsAntigravityRoster =
    Boolean(antigravityProvider) &&
    !antigravityProvider?.usageMetadata?.unverifiableOwner &&
    !streamedRoster?.length &&
    !ownerUsage.remoteUnreachable
  const [rosterRead, setRosterRead] = useState<{
    key: string
    accounts: AntigravityAccountUsage[]
  } | null>(null)
  const rosterKey = `${antigravityRuntime}:${antigravityDistro ?? ''}`
  const antigravityRoster = rosterRead?.key === rosterKey ? rosterRead.accounts : undefined
  if (open && streamedRoster?.length && !antigravityRoster?.length) {
    setRosterRead({ key: rosterKey, accounts: streamedRoster })
  }
  const waitingForRoster = owner !== null && needsAntigravityRoster && !antigravityRoster

  // Why: the saved roster determines half vs. full width before quota readings arrive.
  useEffect(() => {
    if (!open || !owner || !waitingForRoster) {
      return
    }
    let cancelled = false
    void callAntigravityAccounts(
      owner.target,
      antigravityRuntime === 'wsl'
        ? { runtime: 'wsl', wslDistro: antigravityDistro }
        : { runtime: 'host' },
      'List'
    )
      .then((roster) =>
        roster.accounts.map((account) => ({
          accountId: account.id,
          email: account.email,
          displayName: account.displayName,
          active: account.id === roster.activeAccountId,
          rateLimits: null
        }))
      )
      .catch(() => [])
      .then((accounts) => {
        if (!cancelled) {
          setRosterRead({ key: rosterKey, accounts })
        }
      })
    return () => {
      cancelled = true
    }
  }, [open, owner, waitingForRoster, antigravityRuntime, antigravityDistro, rosterKey])

  const chartState = useUsageDetailsChartState(open, envId ?? LOCAL_USAGE_READINGS_HOST_ID)
  const isRemote = envId !== null
  const localEnabled = owner !== null && (!ownerUsage.remoteOwner || wslHostDistro !== null)

  const { accounts: localCodex } = useProviderAccountList(
    'codex',
    runtimeTarget,
    codexSyncKey,
    EMPTY_CODEX_ACCOUNTS,
    localEnabled
  )
  const { accounts: localClaude } = useProviderAccountList(
    'claude',
    runtimeTarget,
    claudeSyncKey,
    EMPTY_CLAUDE_ACCOUNTS,
    localEnabled
  )

  useEffect(() => {
    if (open && localEnabled) {
      void fetchInactiveCodex()
      void fetchInactiveClaude()
    }
  }, [open, localEnabled, fetchInactiveCodex, fetchInactiveClaude])

  const codexProvider = providers.find((p) => p.provider === 'codex') ?? null
  const claudeProvider = providers.find((p) => p.provider === 'claude') ?? null

  const codexInfo = useMemo(() => {
    const rows = getOwnerAccountRows('codex', ownerUsage, localCodex, EMPTY_CODEX_ACCOUNTS)
    const target = wslHostDistro
      ? { runtime: 'wsl' as const, wslDistro: wslHostDistro }
      : rows.usageTarget
    const state = resolveCodexStatusAccountState(settings, rows.roster, envId)
    const req = toCodexStatusRuntimeTarget(target)
    const key = getCodexStatusRuntimeKey(normalizeCodexStatusRuntimeTarget(state, req))
    const groups = buildCodexStatusSwitchGroups(state, req, {
      hostLabel: ownerUsage.remoteOwner?.label
    })
    const group = groups.find((g) => g.key === key) ?? groups[0]
    return { ...rows, target, group, activeTarget: group?.targets.find((item) => item.active) }
  }, [envId, localCodex, ownerUsage, settings, wslHostDistro])

  const claudeInfo = useMemo(() => {
    const rows = getOwnerAccountRows('claude', ownerUsage, localClaude, EMPTY_CLAUDE_ACCOUNTS)
    const target = wslHostDistro
      ? { runtime: 'wsl' as const, wslDistro: wslHostDistro }
      : rows.usageTarget
    const state = resolveClaudeStatusAccountState(
      isRemote ? null : getClaudeAccountSettings(settings),
      rows.roster,
      envId
    )
    const req = toCodexStatusRuntimeTarget(target)
    const key = getClaudeStatusRuntimeKey(normalizeClaudeStatusRuntimeTarget(state, req))
    const groups = buildClaudeStatusSwitchGroups(state, req, {
      hostLabel: ownerUsage.remoteOwner?.label
    })
    const group = groups.find((g) => g.key === key) ?? groups[0]
    return { ...rows, target, group, activeTarget: group?.targets.find((item) => item.active) }
  }, [envId, isRemote, localClaude, ownerUsage, settings, wslHostDistro])

  const codexReset = useCodexResetAction(
    codexProvider ?? EMPTY_CODEX_LIMITS,
    envId,
    isRemote ? ownerUsage.accounts : null,
    open,
    owner !== null &&
      codexProvider !== null &&
      wslHostDistro === null &&
      codexInfo.target.runtime !== 'wsl'
  )
  const codexResetButton =
    codexProvider &&
    codexReset.resetCreditCount !== null &&
    (codexReset.isRedeemingReset ||
      canOfferReset(codexProvider, {
        canRedeemReset: codexReset.canRedeemReset,
        isSelectedAccount: true
      })) ? (
      <CodexResetActionButton
        resetCreditCount={codexReset.resetCreditCount}
        isRedeemingReset={codexReset.isRedeemingReset}
        resetFailed={codexReset.resetFailed}
        disabled={codexReset.resetBlocked}
        onReset={codexReset.handleResetMenuSelect}
        stopRowEvents
      />
    ) : null

  const claudeReset = useClaudeResetSlots({
    claude: claudeProvider,
    hostEnvironmentId: envId,
    hostSnapshot: isRemote ? ownerUsage.accounts : null,
    hostLabel: ownerUsage.remoteOwner?.label,
    menuOpen: open,
    asSubmenu: false,
    disabled: owner === null || claudeProvider === null,
    isWsl: wslHostDistro !== null || claudeInfo.target.runtime === 'wsl',
    needsSignIn: Boolean(claudeInfo.activeTarget?.needsSignIn),
    activeAccountLabel: claudeInfo.rosterKnown ? claudeInfo.activeTarget?.label : undefined,
    resolveHostAccountLabel: (id) => claudeInfo.group?.targets.find((item) => item.id === id)?.label
  })

  const { sections, oldestUpdatedAt, isUpdating } = useMemo(
    () =>
      open
        ? buildUsageDetailsSubmenuData({
            providers,
            ownerUsage,
            antigravityRoster,
            codexInfo,
            claudeInfo,
            display,
            hostId: envId ?? LOCAL_USAGE_READINGS_HOST_ID,
            readings: chartState.readings,
            now,
            t
          })
        : { sections: [], oldestUpdatedAt: null, isUpdating: false },
    [
      antigravityRoster,
      chartState.readings,
      claudeInfo,
      codexInfo,
      display,
      envId,
      now,
      open,
      ownerUsage,
      providers,
      t
    ]
  )

  const codexConfirmAccountLabel = ownerUsage.remoteOwner
    ? codexInfo.group?.targets.find((item) => item.id === codexReset.confirmedResetAccountId)?.label
    : codexInfo.rosterKnown
      ? codexInfo.activeTarget?.label
      : undefined

  return (
    <Dialog open={open && !waitingForRoster} onOpenChange={onOpenChange}>
      <UsageDetailsDialogFrame
        view={chartState.view}
        onViewChange={chartState.setView}
        hasCharts={sections.some(hasUsageDetailsChart)}
        oldestUpdatedAt={oldestUpdatedAt}
        isUpdating={isUpdating}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <UsageDetailsSubContentView
          sections={sections}
          display={display}
          view={chartState.view}
          readings={chartState.readings}
          readingsHostId={envId ?? LOCAL_USAGE_READINGS_HOST_ID}
          now={now}
          canSignIn={canSignIn}
          onSignIn={onSignIn}
          onManageAccounts={onManageAccounts}
          resetActionByProvider={{ codex: codexResetButton, claude: claudeReset.rowAction }}
        />
      </UsageDetailsDialogFrame>
      {codexProvider ? (
        <CodexResetConfirmation
          open={codexReset.resetConfirmOpen}
          onOpenChange={codexReset.setResetConfirmOpen}
          skipFutureResetConfirm={codexReset.skipFutureResetConfirm}
          onSkipChange={codexReset.setSkipFutureResetConfirm}
          isRedeemingReset={codexReset.isRedeemingReset}
          onConfirm={codexReset.handleConfirmReset}
          accountLabel={codexConfirmAccountLabel}
          hostLabel={ownerUsage.remoteOwner?.label}
        />
      ) : null}
      {claudeReset.dialog}
    </Dialog>
  )
}

export function UsageDetailsDialogFrame({
  children,
  onCloseAutoFocus,
  ...header
}: React.ComponentProps<typeof UsageDetailsDialogHeader> & {
  onCloseAutoFocus?: (event: Event) => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <DialogContent
      {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
      showCloseButton={false}
      aria-describedby={undefined}
      className="flex max-h-[min(820px,90vh)] w-[min(980px,calc(100vw-3rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      overlayClassName="usage-details-scrim"
      onOpenAutoFocus={(event) => {
        const title =
          event.target instanceof HTMLElement
            ? event.target.querySelector<HTMLElement>('[data-slot="dialog-title"]')
            : null
        if (title) {
          event.preventDefault()
          title.focus()
        }
      }}
      onCloseAutoFocus={onCloseAutoFocus}
      onInteractOutside={(event) => {
        if (
          isUsageDialogTarget(event.target) &&
          event.target instanceof Element &&
          !event.target.closest('.usage-details-scrim')
        ) {
          event.preventDefault()
        }
      }}
    >
      <UsageDetailsDialogHeader {...header} />
      {children}
    </DialogContent>
  )
}
