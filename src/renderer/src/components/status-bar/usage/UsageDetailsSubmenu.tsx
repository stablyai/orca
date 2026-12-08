import React, { useCallback, useMemo, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../../store/index'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { LOCAL_USAGE_READINGS_HOST_ID } from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { hostSystemDefaultUsageId } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { isUsageDialogTarget } from './ProviderDetailsMenu'
import { isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'
import { formatPlanLabel } from './usage-roster-formatting'
import { canOfferReset } from './usage-row-actions'
import {
  buildAccountRowFromLimits,
  buildSingleProviderAccountRow,
  buildUsageDetailsSection,
  sortUsageDetailsSections,
  type UsageDetailsAgentSection
} from './usage-details-model'
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
import { isUsageViewPickerTarget, useUsageDetailsChartState } from './UsageDetailsViewPicker'
import { useUsageDetailsSubmenuLayout } from './usage-details-submenu-layout'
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
  claudeRowUsageId,
  getCodexStatusRuntimeKey,
  toCodexStatusRuntimeTarget
} from '../accounts/status-bar-runtime-targets'
import { isClaudeAccountNotChecked } from '../accounts/AccountUsageGauge'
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

/** Submenu trigger + popover mounted at the bottom of UsageRosterPanel. */
export const USAGE_ROSTER_FOOTER_ROW_CLASS =
  'w-full cursor-pointer justify-between rounded-none px-3.5 py-2.5 text-[13px] text-foreground'

export function UsageDetailsSubmenu({
  providers,
  ownerUsage,
  display,
  now,
  disabled = false,
  canSignIn,
  onSignIn,
  onManageAccounts
}: {
  providers: readonly ProviderRateLimits[]
  ownerUsage: OwnerUsageRateLimits
  display: UsagePercentageDisplay
  now: number
  disabled?: boolean
  canSignIn: (provider: ProviderId) => boolean
  onSignIn: (provider: ProviderId) => void
  onManageAccounts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLDivElement>(null)
  const submenuLayout = useUsageDetailsSubmenuLayout(open, triggerRef)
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
  const chartState = useUsageDetailsChartState(open, envId ?? LOCAL_USAGE_READINGS_HOST_ID)
  const isRemote = envId !== null
  const localEnabled = owner !== null && (!ownerUsage.remoteOwner || wslHostDistro !== null)

  const { accounts: localCodex, loadAccounts: loadCodex } = useProviderAccountList(
    'codex',
    runtimeTarget,
    codexSyncKey,
    EMPTY_CODEX_ACCOUNTS,
    localEnabled
  )
  const { accounts: localClaude, loadAccounts: loadClaude } = useProviderAccountList(
    'claude',
    runtimeTarget,
    claudeSyncKey,
    EMPTY_CLAUDE_ACCOUNTS,
    localEnabled
  )

  const handleOpenChange = useCallback(
    (nextOpen: boolean): void => {
      setOpen(nextOpen)
      if (!nextOpen) {
        return
      }
      if (localEnabled) {
        void loadCodex().catch(() => {})
        void loadClaude().catch(() => {})
        void fetchInactiveCodex()
        void fetchInactiveClaude()
      }
    },
    [fetchInactiveClaude, fetchInactiveCodex, loadClaude, loadCodex, localEnabled]
  )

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

  const { sections, oldestUpdatedAt } = useMemo(() => {
    if (!open) {
      return { sections: [], oldestUpdatedAt: null }
    }
    const savedAgLabel = t('accounts.antigravity.saved', 'Saved Google account')
    const built: UsageDetailsAgentSection[] = []

    for (const provider of providers) {
      if (isOwnerNotSetUpPlaceholder(provider)) {
        continue
      }
      if (
        provider.provider === 'codex' &&
        codexInfo.rosterKnown &&
        codexInfo.group?.targets.length
      ) {
        const rows = codexInfo.group.targets.map((target) => {
          const uid = target.id ?? hostSystemDefaultUsageId('codex', target.runtimeTarget)
          const inactive = uid
            ? codexInfo.inactiveAccounts.find((a) => a.accountId === uid)
            : undefined
          const limits = target.active ? provider : (inactive?.rateLimits ?? null)
          return buildAccountRowFromLimits({
            id: target.id ?? 'system',
            label: target.name,
            sub: formatPlanLabel(limits?.planType, 'codex') ?? target.detail ?? null,
            active: target.active,
            limits,
            isFetching: target.active
              ? provider.status === 'fetching'
              : Boolean(inactive?.isFetching),
            signedOut: target.active
              ? provider.status === 'error' && isCodexUsageSignInRequired(provider)
              : limits?.status === 'error' && isCodexUsageSignInRequired(limits),
            now,
            t
          })
        })
        built.push(buildUsageDetailsSection(provider, rows, display, now))
        continue
      }
      if (
        provider.provider === 'claude' &&
        claudeInfo.rosterKnown &&
        claudeInfo.group?.targets.length
      ) {
        const rows = claudeInfo.group.targets.map((target) => {
          const inactive = claudeInfo.inactiveAccounts.find(
            (a) => a.accountId === claudeRowUsageId(target)
          )
          const signedOut = Boolean(target.needsSignIn && !target.usableAccountId)
          const limits =
            target.active && !target.needsSignIn ? provider : (inactive?.rateLimits ?? null)
          const isFetching =
            target.active && !target.needsSignIn
              ? provider.status === 'fetching'
              : Boolean(inactive?.isFetching)
          return buildAccountRowFromLimits({
            id: target.id ?? 'system',
            label: target.label,
            sub:
              formatPlanLabel(limits?.planType, 'claude') ?? target.detail ?? target.hint ?? null,
            active: target.active,
            limits,
            isFetching,
            signedOut,
            notChecked: !signedOut && !isFetching && isClaudeAccountNotChecked(limits),
            now,
            t
          })
        })
        built.push(buildUsageDetailsSection(provider, rows, display, now))
        continue
      }
      if (provider.provider === 'antigravity' && !provider.usageMetadata?.unverifiableOwner) {
        const stream = ownerUsage.rateLimits.antigravityAccounts ?? []
        if (stream.length > 0) {
          const liveId = provider.usageMetadata?.account?.id ?? null
          const rows = stream.map((account) => {
            const showsLive = account.active && (liveId === null || liveId === account.accountId)
            const limits = showsLive ? provider : account.rateLimits
            const isFetching = showsLive && provider.status === 'fetching'
            const label = getOptionalEmailAccountPrimaryLabel(account, savedAgLabel)
            return buildAccountRowFromLimits({
              id: account.accountId,
              label,
              sub: account.email && label !== account.email ? account.email : null,
              active: account.active,
              limits,
              isFetching,
              notChecked: !isFetching && !limits,
              now,
              t
            })
          })
          built.push(buildUsageDetailsSection(provider, rows, display, now))
          continue
        }
      }
      built.push(
        buildUsageDetailsSection(
          provider,
          [buildSingleProviderAccountRow(provider, now, t)],
          display,
          now
        )
      )
    }
    const sorted = sortUsageDetailsSections(built)
    const times = sorted.map((s) => s.oldestUpdatedAt).filter((v): v is number => v !== null)
    return { sections: sorted, oldestUpdatedAt: times.length > 0 ? Math.min(...times) : null }
  }, [
    claudeInfo,
    codexInfo,
    display,
    now,
    open,
    ownerUsage.rateLimits.antigravityAccounts,
    providers,
    t
  ])

  const codexConfirmAccountLabel = ownerUsage.remoteOwner
    ? codexInfo.group?.targets.find((item) => item.id === codexReset.confirmedResetAccountId)?.label
    : codexInfo.rosterKnown
      ? codexInfo.activeTarget?.label
      : undefined

  return (
    <DropdownMenuSub open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuSubTrigger
        ref={triggerRef}
        disabled={disabled}
        hideChevron
        className={USAGE_ROSTER_FOOTER_ROW_CLASS}
      >
        {t('auto.components.status.bar.UsageDetails.title', 'Usage details')}
        <ChevronRight size={14} className="text-muted-foreground" />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        sideOffset={submenuLayout?.sideOffset ?? 0}
        collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
        variant="picker"
        style={submenuLayout ? { maxWidth: submenuLayout.maxWidth } : undefined}
        className="flex w-max min-w-[min(520px,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] max-h-[min(640px,calc(100vh-4rem))] flex-col overflow-hidden"
        onInteractOutside={(event) => {
          if (isUsageDialogTarget(event.target) || isUsageViewPickerTarget(event.target)) {
            event.preventDefault()
          }
        }}
      >
        <UsageDetailsSubContentView
          sections={sections}
          display={display}
          view={chartState.view}
          onViewChange={chartState.setView}
          readings={chartState.readings}
          readingsHostId={envId ?? LOCAL_USAGE_READINGS_HOST_ID}
          now={now}
          oldestUpdatedAt={oldestUpdatedAt}
          canSignIn={canSignIn}
          onSignIn={onSignIn}
          onManageAccounts={onManageAccounts}
          resetActionByProvider={{ codex: codexResetButton, claude: claudeReset.rowAction }}
        />
      </DropdownMenuSubContent>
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
    </DropdownMenuSub>
  )
}
