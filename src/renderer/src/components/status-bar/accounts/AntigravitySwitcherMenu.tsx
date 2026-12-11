import React, { useCallback, useEffect, useRef, useState } from 'react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  handleRunningAntigravityTerminalsAfterSelect,
  readAntigravityRunningSessionsPolicy
} from '@/lib/provider-accounts/antigravity-account-switch-sessions'
import {
  announceAntigravityAccountSwitch,
  announceAntigravityAccountSwitchFailure
} from '@/lib/provider-accounts/antigravity-account-switch-toasts'
import {
  callAntigravityAccounts,
  selectAntigravityAccount
} from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { useAppStore } from '../../../store/index'
import { ACCOUNTS_SECTION_IDS } from '../../settings/accounts/accounts-search'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  getOptionalEmailAccountInlineLabel,
  getOptionalEmailAccountPrimaryLabel
} from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { formatResetCreditExpiry, formatTimeAgo } from '../usage/provider-usage-panel'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { AccountSwitchSection } from './AccountSwitchList'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { AccountUsageGauge } from './AccountUsageGauge'
import { AntigravityUnreadUsage, antigravityUnreadStatusResolver } from './AntigravityUnreadUsage'
import { CodexResetCredits } from './CodexResetCredits'
import { getAccountOwnerKey } from './owner-account-rows'

const noop = (): void => {}

type AntigravitySwitcherProps = {
  antigravity: ProviderRateLimits
  ownerUsage: OwnerUsageRateLimits
  asSubmenu?: boolean
  triggerContent?: React.ReactNode
}

type AntigravitySwitcherRow = {
  id: string
  label: string
  inlineLabel: string
  detail?: string
  active: boolean
  /** True when agy already holds this account and launches keep it, so clicking is a no-op. */
  current: boolean
  cachedUsage: ProviderRateLimits | null
}

function resolveAntigravityTarget(
  owner: AccountOwner,
  ownerUsage: OwnerUsageRateLimits
): AntigravityAccountTarget {
  if (owner.wslHostDistro !== null) {
    return { runtime: 'wsl', wslDistro: owner.wslHostDistro }
  }
  const usageTarget = ownerUsage.rateLimits.antigravityTarget
  if (usageTarget?.runtime === 'wsl') {
    return { runtime: 'wsl', wslDistro: usageTarget.wslDistro ?? null }
  }
  return { runtime: 'host' }
}

/** What saved-account rows say when agy's live login drifted from Orca's selection. */
function antigravityDriftNotes(state: AntigravityAccountState | null): {
  launchesUse: string | null
  changed: boolean
} {
  if (!state) {
    return { launchesUse: null, changed: false }
  }
  const unread = state.currentAccount?.unread === true
  const moved =
    !unread && state.selectedAccountId !== null && state.activeAccountId !== state.selectedAccountId
  const launchesUse =
    moved &&
    state.restoresSelectionAtLaunch === true &&
    state.activeAccountId !== null &&
    state.accounts.some((account) => account.id === state.selectedAccountId)
      ? state.selectedAccountId
      : null
  const changed = moved && (!state.currentAccount || state.activeAccountId === null)
  return { launchesUse, changed }
}

export function AntigravitySwitcherMenu(props: AntigravitySwitcherProps): React.JSX.Element {
  const t = useTranslate()
  const owner = props.ownerUsage.owner
  if (!owner) {
    return (
      <ProviderDetailsMenu
        provider={props.antigravity}
        asSubmenu={props.asSubmenu}
        triggerContent={props.triggerContent}
        ariaLabel={t(
          'accounts.antigravity.openSwitcherAria',
          'Open Antigravity details and account switcher'
        )}
      />
    )
  }
  const runtimeTarget = resolveAntigravityTarget(owner, props.ownerUsage)
  const targetKey = `${runtimeTarget.runtime}:${runtimeTarget.wslDistro ?? ''}`
  return (
    <AntigravitySwitcherForOwner
      {...props}
      owner={owner}
      runtimeTarget={runtimeTarget}
      key={`${getAccountOwnerKey(owner)}:${targetKey}`}
    />
  )
}

function AntigravitySwitcherForOwner({
  antigravity,
  ownerUsage,
  asSubmenu = false,
  triggerContent,
  owner,
  runtimeTarget
}: AntigravitySwitcherProps & {
  owner: AccountOwner
  runtimeTarget: AntigravityAccountTarget
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [isSwitching, setIsSwitching] = useState(false)
  const [listedState, setListedState] = useState<AntigravityAccountState | null>(null)
  const mountedRef = useRef(true)
  const listRequestRef = useRef(0)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const fetchInactiveAntigravityAccountUsage = useAppStore(
    (s) => s.fetchInactiveAntigravityAccountUsage
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const targetRuntime = runtimeTarget.runtime
  const targetWslDistro = runtimeTarget.wslDistro ?? null
  const loadAccounts = useCallback(async (): Promise<void> => {
    const requestId = ++listRequestRef.current
    const target: AntigravityAccountTarget =
      targetRuntime === 'wsl' ? { runtime: 'wsl', wslDistro: targetWslDistro } : { runtime: 'host' }
    try {
      const next = await callAntigravityAccounts(owner.target, target, 'List')
      if (mountedRef.current && requestId === listRequestRef.current) {
        setListedState(next)
      }
    } catch {
      // Older remote hosts or unreachable targets fall back cleanly to streamed accounts.
    }
  }, [owner.target, targetRuntime, targetWslDistro])

  const handleOpenChange = useCallback(
    (nextOpen: boolean): void => {
      setOpen(nextOpen)
      if (nextOpen) {
        // List is prompt-free on macOS and refreshes any accounts added or renamed in Settings.
        void loadAccounts()
        if (owner.target.kind === 'local' && targetRuntime === 'host') {
          void fetchInactiveAntigravityAccountUsage()
        }
      }
    },
    [fetchInactiveAntigravityAccountUsage, loadAccounts, owner.target.kind, targetRuntime]
  )

  const openAccountSettings = useCallback((): void => {
    setOpen(false)
    openSettingsTarget({
      pane: 'accounts',
      repoId: null,
      sectionId: ACCOUNTS_SECTION_IDS.antigravity,
      hostScope: owner.target
    })
    openSettingsPage()
  }, [openSettingsPage, openSettingsTarget, owner.target])

  const handleSelectAccount = async (accountId: string): Promise<void> => {
    if (isSwitching) {
      return
    }
    setIsSwitching(true)
    await runWithFinally(
      async () => {
        try {
          const previous = listedState
          const next = await selectAntigravityAccount(
            owner.target,
            runtimeTarget,
            accountId,
            readAntigravityRunningSessionsPolicy()
          )
          if (mountedRef.current) {
            listRequestRef.current += 1
            setListedState(next)
          }
          if (
            handleRunningAntigravityTerminalsAfterSelect({
              owner: owner.target,
              target: runtimeTarget,
              previous,
              next,
              accountId
            }) !== 'handled'
          ) {
            announceAntigravityAccountSwitch(next, accountId, runtimeTarget.runtime === 'host')
          }
        } catch (cause) {
          console.error('Failed to switch Antigravity account from status bar:', cause)
          announceAntigravityAccountSwitchFailure(cause)
          void loadAccounts()
        }
      },
      () => {
        if (mountedRef.current) {
          setIsSwitching(false)
        }
      }
    )
  }

  const streamAccounts = antigravity.usageMetadata?.unverifiableOwner
    ? []
    : (ownerUsage.rateLimits.antigravityAccounts ?? [])
  const cachedById = new Map(streamAccounts.map((account) => [account.accountId, account]))
  // Why: only a local host off Windows reads inactive accounts; an older or unreachable host can't say.
  const unreadStatusFor = antigravityUnreadStatusResolver(
    owner.target.kind === 'local',
    targetRuntime === 'host' && !navigator.userAgent.includes('Windows'),
    antigravity.usageMetadata?.unverifiableOwner
      ? undefined
      : ownerUsage.rateLimits.inactiveAntigravityReads
  )
  const { launchesUse, changed } = antigravityDriftNotes(listedState)

  const streamActiveId = streamAccounts.find((account) => account.active)?.accountId ?? null
  const streamSelectedId = streamAccounts.find((account) => account.selected)?.accountId ?? null
  const liveAccountId = antigravity.usageMetadata?.account?.id ?? null
  // Reconcile retained List state when another client (e.g. mobile) switches accounts live.
  const externalSwitch =
    listedState !== null &&
    streamActiveId !== null &&
    streamActiveId !== listedState.activeAccountId
  const activeAccountId = externalSwitch
    ? streamActiveId
    : listedState
      ? listedState.activeAccountId
      : streamActiveId
  const selectedAccountId = externalSwitch
    ? streamSelectedId
    : listedState
      ? listedState.selectedAccountId
      : streamSelectedId

  const sourceAccounts = listedState
    ? listedState.accounts.map((account) => {
        const cached = cachedById.get(account.id)
        return {
          id: account.id,
          email: account.email,
          displayName: cached ? cached.displayName : account.displayName
        }
      })
    : streamAccounts.map((account) => ({
        id: account.accountId,
        email: account.email,
        displayName: account.displayName
      }))

  const savedLabel = t('accounts.antigravity.saved', 'Saved Google account')
  const rows: AntigravitySwitcherRow[] = sourceAccounts.map((account) => {
    const active = activeAccountId === account.id
    const current = active && (selectedAccountId === null || selectedAccountId === account.id)
    const cachedUsage = cachedById.get(account.id)?.rateLimits ?? null
    const label = getOptionalEmailAccountPrimaryLabel(account, savedLabel)
    const inlineLabel = getOptionalEmailAccountInlineLabel(account, savedLabel)
    const namedEmail = account.email && label !== account.email ? account.email : null
    const statusDetail =
      !externalSwitch && account.id === launchesUse
        ? t('accounts.antigravity.launchesUse', 'New agy launches use this account')
        : !externalSwitch && launchesUse && active
          ? t('accounts.antigravity.loginNow', "agy's login right now")
          : !active && cachedUsage?.updatedAt
            ? t('accounts.antigravity.lastReadAgo', 'Last read {{time}}', {
                time: formatTimeAgo(cachedUsage.updatedAt, t)
              })
            : null
    const detail = [namedEmail, statusDetail].filter(Boolean).join(' · ') || undefined
    return {
      id: account.id,
      label,
      inlineLabel,
      detail,
      active,
      current,
      cachedUsage
    }
  })

  const liveReadingRow = liveAccountId ? rows.find((row) => row.id === liveAccountId) : undefined
  const activeRow = rows.find((row) => row.active)
  const accountLabel =
    liveReadingRow?.inlineLabel ??
    antigravity.usageMetadata?.account?.email ??
    activeRow?.inlineLabel ??
    listedState?.currentAccount?.email ??
    undefined

  const renderRowUsage = (row: AntigravitySwitcherRow): React.ReactNode => {
    const showsLiveReading = row.active && (liveAccountId === null || liveAccountId === row.id)
    if (showsLiveReading) {
      if (antigravity.status === 'fetching' && !hasUsageData(antigravity)) {
        return <InlineUsageSkeleton />
      }
      return (
        <AccountUsageGauge limits={antigravity} isFetching={antigravity.status === 'fetching'} />
      )
    }
    if (row.cachedUsage) {
      return <AccountUsageGauge limits={row.cachedUsage} isFetching={false} />
    }
    const unread = unreadStatusFor(row.id)
    return unread === null ? null : <AntigravityUnreadUsage status={unread} />
  }

  const resetCreditCount = antigravity.rateLimitResetCredits?.availableCount ?? 0
  const resetCreditsFooter =
    resetCreditCount > 0 ? (
      <CodexResetCredits
        unsupportedRuntime="antigravity"
        resetCreditCount={resetCreditCount}
        resetCreditExpiry={formatResetCreditExpiry(
          antigravity.rateLimitResetCredits?.nextExpiresAt,
          resetCreditCount,
          t
        )}
        canRedeemReset={false}
        isRedeemingReset={false}
        onReset={noop}
      />
    ) : null

  return (
    <ProviderDetailsMenu
      provider={antigravity}
      asSubmenu={asSubmenu}
      triggerContent={triggerContent}
      ariaLabel={t(
        'accounts.antigravity.openSwitcherAria',
        'Open Antigravity details and account switcher'
      )}
      variant="account"
      accountLabel={accountLabel}
      panelFooter={
        changed || resetCreditsFooter ? (
          <div className="space-y-2">
            {resetCreditsFooter}
            {changed ? (
              <p className="text-[11px] text-muted-foreground">
                {t(
                  'accounts.antigravity.changed',
                  'The native account changed. Select a saved account again before launching agy.'
                )}
              </p>
            ) : null}
          </div>
        ) : undefined
      }
      open={open}
      onOpenChange={handleOpenChange}
    >
      {rows.length > 0 ? (
        <AccountSwitchSection
          heading={t('auto.components.status.bar.AccountSwitchList.accounts', 'Accounts')}
          targets={rows}
          panelShowsActiveAccount={Boolean(accountLabel)}
          onOpenSettings={openAccountSettings}
        >
          {rows.map((row) => (
            <AccountSwitchRowItem
              key={row.id}
              label={row.label}
              detail={row.detail}
              active={row.active}
              disabled={isSwitching || row.current}
              onSelect={(event) => {
                // Keep the menu open while switching so any running-terminal prompt stays in flow.
                event.preventDefault()
                if (!row.current) {
                  void handleSelectAccount(row.id)
                }
              }}
            >
              {renderRowUsage(row)}
            </AccountSwitchRowItem>
          ))}
        </AccountSwitchSection>
      ) : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={openAccountSettings}>
            {t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
          </DropdownMenuItem>
        </>
      )}
    </ProviderDetailsMenu>
  )
}
