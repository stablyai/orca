import React, { useCallback, useMemo, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../store/index'
import { appStoreActions } from '@/store/actions'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { LOCAL_USAGE_READINGS_HOST_ID } from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { isUsageDialogTarget } from './ProviderDetailsMenu'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'
import { canOfferReset } from './usage-row-actions'
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
import { buildUsageDetailsSubmenuData } from './usage-details-readings-fallback'
import { useUsageDetailsChartState } from './UsageDetailsViewPicker'
import { applyPausedAccountsToSections } from './use-usage-details-paused-accounts'
import {
  USAGE_DETAILS_MIN_WIDTH,
  USAGE_DETAILS_MIN_WIDTH_WITH_RAIL,
  useUsageDetailsSubmenuLayout
} from './usage-details-submenu-layout'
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

/** Submenu trigger + popover mounted at the bottom of UsageRosterPanel. */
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
  const settings = useAppStore((s) => s.settings)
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
  const chartState = useUsageDetailsChartState(
    open,
    envId ?? LOCAL_USAGE_READINGS_HOST_ID,
    wslHostDistro === null
  )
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
        void appStoreActions.fetchInactiveCodexAccountUsage()
        void appStoreActions.fetchInactiveClaudeAccountUsage()
      }
    },
    [loadClaude, loadCodex, localEnabled]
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

  const { sections, lastUpdatedAt, isUpdating } = useMemo(() => {
    if (!open) {
      return { sections: [], lastUpdatedAt: null, isUpdating: false }
    }
    const built = buildUsageDetailsSubmenuData({
      providers,
      ownerUsage,
      codexInfo,
      claudeInfo,
      display,
      hostId: envId ?? LOCAL_USAGE_READINGS_HOST_ID,
      readings: chartState.readings,
      now,
      t
    })
    return {
      ...built,
      sections: applyPausedAccountsToSections(built.sections, chartState.pausedAccounts, {
        codex: wslHostDistro === null && codexInfo.target.runtime === 'host',
        claude: wslHostDistro === null && claudeInfo.target.runtime === 'host',
        antigravity:
          wslHostDistro === null && ownerUsage.rateLimits.antigravityTarget?.runtime !== 'wsl'
      })
    }
  }, [
    chartState.pausedAccounts,
    chartState.readings,
    claudeInfo,
    codexInfo,
    display,
    envId,
    now,
    open,
    ownerUsage,
    providers,
    t,
    wslHostDistro
  ])

  const hasRail = sections.length > 1
  const submenuLayout = useUsageDetailsSubmenuLayout(
    open,
    triggerRef,
    hasRail ? USAGE_DETAILS_MIN_WIDTH_WITH_RAIL : USAGE_DETAILS_MIN_WIDTH
  )

  const codexConfirmAccountLabel = ownerUsage.remoteOwner
    ? codexInfo.group?.targets.find((item) => item.id === codexReset.confirmedResetAccountId)?.label
    : codexInfo.rosterKnown
      ? codexInfo.activeTarget?.label
      : undefined

  return (
    <DropdownMenuSub open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuSubTrigger ref={triggerRef} disabled={disabled} variant="roster-row" hideChevron>
        {t('auto.components.status.bar.UsageDetails.title', 'Usage details')}
        <ChevronRight size={14} className="text-muted-foreground" />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        sideOffset={submenuLayout?.sideOffset ?? 0}
        collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
        variant="picker"
        style={submenuLayout ? { maxWidth: submenuLayout.maxWidth } : undefined}
        className={cn(
          'flex max-w-[calc(100vw-1rem)] max-h-[min(640px,calc(100vh-4rem))] flex-col overflow-hidden',
          hasRail ? 'w-[min(512px,calc(100vw-1rem))]' : 'w-[min(460px,calc(100vw-1rem))]'
        )}
        onInteractOutside={(event) => {
          if (isUsageDialogTarget(event.target)) {
            event.preventDefault()
          }
        }}
      >
        <UsageDetailsSubContentView
          sections={sections}
          display={display}
          view={chartState.legacyGlobalView}
          viewByAgent={chartState.viewByAgent}
          onAgentViewChange={chartState.setViewForAgent}
          readings={chartState.readings}
          readingsHostId={envId ?? LOCAL_USAGE_READINGS_HOST_ID}
          now={now}
          lastUpdatedAt={lastUpdatedAt}
          isUpdating={isUpdating}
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
