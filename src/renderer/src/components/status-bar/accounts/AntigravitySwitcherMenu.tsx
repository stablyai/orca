import React, { useCallback, useState } from 'react'
import { Collapse } from '@/components/ui/collapse'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  loadAntigravityAccountSwitchSessions,
  warnRunningAntigravityTerminalsUnchecked,
  readAntigravityRunningSessionsPolicy
} from '@/lib/provider-accounts/antigravity-account-switch-prompt'
import {
  announceAntigravityAccountSwitch,
  announceAntigravityAccountSwitchFailure
} from '@/lib/provider-accounts/antigravity-account-switch-toasts'
import { selectAntigravityAccount } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { ACCOUNTS_SECTION_IDS } from '../../settings/accounts/accounts-search'
import { useOnLaterChange } from '@/runtime/provider-accounts/sign-in/use-on-later-change'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  ANTIGRAVITY_CLI_LOGIN_ID,
  antigravityCliLogin,
  antigravityCliLoginUsage
} from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import {
  getOptionalEmailAccountInlineLabel,
  getOptionalEmailAccountPrimaryLabel
} from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { formatResetCreditExpiry, formatTimeAgo } from '../usage/provider-usage-labels'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { AccountSwitchSection } from './AccountSwitchList'
import { antigravityChatBillingSource } from '@/components/provider-accounts/antigravity-chat-billing-words'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { AccountUsageGauge } from './AccountUsageGauge'
import { AntigravityUnreadUsage, antigravityUnreadStatusResolver } from './AntigravityUnreadUsage'
import { CodexResetCredits } from './CodexResetCredits'
import { getAccountOwnerKey } from './owner-account-rows'
import { appStoreActions } from '@/store/actions'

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

function isLocalDarwinDesktopHost(owner: AccountOwner, target: AntigravityAccountTarget): boolean {
  return (
    owner.target.kind === 'local' &&
    target.runtime === 'host' &&
    !isWebClientLocation() &&
    typeof window !== 'undefined' &&
    window.api?.platform?.get?.()?.platform === 'darwin'
  )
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
    !unread &&
    !state.signedOutAccountIds &&
    state.selectedAccountId !== null &&
    state.activeAccountId !== state.selectedAccountId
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

/** The computer's own login, first in the list as the other agents' is; null where it isn't a choice. */
function cliLoginRow(
  state: AntigravityAccountState | null,
  live: ProviderRateLimits,
  lastRead: ProviderRateLimits | null | undefined,
  savedReading: (accountId: string) => ProviderRateLimits | null | undefined,
  t: Translate
): AntigravitySwitcherRow | null {
  const cli = antigravityCliLogin(state)
  if (!cli) {
    return null
  }
  const label = cliLoginLabel('antigravity', t)
  const cachedUsage = antigravityCliLoginUsage(cli, live, lastRead, savedReading)
  return {
    id: ANTIGRAVITY_CLI_LOGIN_ID,
    label,
    inlineLabel: label,
    detail:
      !cli.active && cachedUsage?.updatedAt
        ? t('accounts.antigravity.lastReadAgo', 'Last read {{time}}', {
            time: formatTimeAgo(cachedUsage.updatedAt, t)
          })
        : undefined,
    active: cli.active,
    current: cli.active,
    cachedUsage
  }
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
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const openSettingsPage = appStoreActions.openSettingsPage
  const fetchInactiveAntigravityAccountUsage = appStoreActions.fetchInactiveAntigravityAccountUsage

  const targetRuntime = runtimeTarget.runtime
  const darwinUsageMenu = isLocalDarwinDesktopHost(owner, runtimeTarget)
  const streamAccounts = antigravity.usageMetadata?.unverifiableOwner
    ? []
    : (ownerUsage.rateLimits.antigravityAccounts ?? [])
  const cachedById = new Map(streamAccounts.map((account) => [account.accountId, account]))
  const streamActiveId = streamAccounts.find((account) => account.active)?.accountId ?? null
  const streamSelectedId = streamAccounts.find((account) => account.selected)?.accountId ?? null
  const liveAccountId = antigravity.usageMetadata?.account?.id ?? null

  const { state, activeAccountId, selectedAccountId, refresh, apply, captureSequence } =
    useAgyAccountList(owner.target, runtimeTarget, {
      follow: open,
      usageMenu: darwinUsageMenu,
      fallback: {
        liveAccountId,
        activeAccountId: streamActiveId,
        selectedAccountId: streamSelectedId
      }
    })

  // If the usage stream reports a new active account while open (e.g. WSL or remote client switch),
  // re-list once instead of overriding store state with a potentially stale stream id.
  useOnLaterChange(
    open ? streamActiveId : null,
    () => void refresh({ fresh: true, quiet: true }),
    darwinUsageMenu && !open
  )

  const handleOpenChange = useCallback(
    (nextOpen: boolean): void => {
      setOpen(nextOpen)
      if (
        nextOpen &&
        owner.target.kind === 'local' &&
        targetRuntime === 'host' &&
        !darwinUsageMenu
      ) {
        void fetchInactiveAntigravityAccountUsage()
      }
    },
    [darwinUsageMenu, fetchInactiveAntigravityAccountUsage, owner.target.kind, targetRuntime]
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

  const handleSelectAccount = async (accountId: string | null): Promise<void> => {
    if (isSwitching) {
      return
    }
    setIsSwitching(true)
    await runWithFinally(
      async () => {
        try {
          const previous = state
          const startedAt = captureSequence()
          // Load in parallel with the switch RPC and contain chunk errors so a succeeded switch is never reported as failed.
          const sessionsPromise = loadAntigravityAccountSwitchSessions().catch((error: unknown) => {
            console.error('Failed to load Antigravity account switch session handler:', error)
            return null
          })
          const next = await selectAntigravityAccount(
            owner.target,
            runtimeTarget,
            accountId,
            readAntigravityRunningSessionsPolicy()
          )
          apply(next, startedAt)
          const sessions = await sessionsPromise
          if (
            !sessions ||
            sessions.handleRunningAntigravityTerminalsAfterSelect({
              owner: owner.target,
              target: runtimeTarget,
              previous,
              next,
              accountId
            }) !== 'handled'
          ) {
            announceAntigravityAccountSwitch(next, accountId, runtimeTarget.runtime === 'host')
          }
          if (!sessions) {
            warnRunningAntigravityTerminalsUnchecked(next)
          }
        } catch (cause) {
          console.error('Failed to switch Antigravity account from status bar:', cause)
          announceAntigravityAccountSwitchFailure(cause)
          void refresh({ fresh: true, quiet: true })
        }
      },
      () => {
        setIsSwitching(false)
      }
    )
  }

  const unreadStatusFor = antigravityUnreadStatusResolver(
    antigravity.usageMetadata?.unverifiableOwner
      ? undefined
      : ownerUsage.rateLimits.inactiveAntigravityReads
  )
  const { launchesUse, changed } = antigravityDriftNotes(state)

  const sourceAccounts = state
    ? state.accounts.map((account) => ({
        id: account.id,
        email: account.email,
        displayName: account.displayName
      }))
    : streamAccounts.map((account) => ({
        id: account.accountId,
        email: account.email,
        displayName: account.displayName
      }))

  const savedLabel = t('accounts.antigravity.saved', 'Saved Google account')
  const rows: AntigravitySwitcherRow[] = sourceAccounts.map((account) => {
    const active = (state?.signedOutAccountIds ? selectedAccountId : activeAccountId) === account.id
    // Choosing an account again repairs one that a terminal signed in as somebody else.
    const current =
      active &&
      (selectedAccountId === null || selectedAccountId === account.id) &&
      !state?.signedOutAccountIds?.includes(account.id)
    const cachedUsage = cachedById.get(account.id)?.rateLimits ?? null
    const label = getOptionalEmailAccountPrimaryLabel(account, savedLabel)
    const inlineLabel = getOptionalEmailAccountInlineLabel(account, savedLabel)
    const namedEmail = account.email && label !== account.email ? account.email : null
    const statusDetail =
      account.id === launchesUse
        ? t('accounts.antigravity.launchesUse', 'New agy launches use this account')
        : launchesUse && active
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

  const cliRow = cliLoginRow(
    state,
    antigravity,
    ownerUsage.rateLimits.antigravityCliLogin,
    (id) => cachedById.get(id)?.rateLimits,
    t
  )
  if (cliRow) {
    rows.unshift(cliRow)
  }

  const liveReadingRow = liveAccountId ? rows.find((row) => row.id === liveAccountId) : undefined
  const activeRow = rows.find((row) => row.active)
  const chatBilling = antigravityChatBillingSource(antigravity.usageMetadata?.chatBilledMethod, t)
  const accountLabel =
    chatBilling?.name ??
    (cliRow?.active && cliRow.cachedUsage ? cliRow : liveReadingRow)?.inlineLabel ??
    antigravity.usageMetadata?.account?.email ??
    activeRow?.inlineLabel ??
    state?.currentAccount?.email ??
    undefined

  const renderRowUsage = (row: AntigravitySwitcherRow): React.ReactNode => {
    const showsLiveReading =
      row.active &&
      (row === cliRow
        ? row.cachedUsage !== null
        : liveAccountId === null || liveAccountId === row.id)
    // Chats billing Google Cloud leave the live reading without windows; the account keeps its own.
    if (showsLiveReading && !(antigravity.usageMetadata?.chatBilledMethod && row.cachedUsage)) {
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
    if (row === cliRow && row.active) {
      return <InlineUsageSkeleton />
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

  const showPanelFooter = changed || resetCreditsFooter !== null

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
        <Collapse open={showPanelFooter} className="-mt-3 flow-root">
          <div className="space-y-2 pt-3">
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
        </Collapse>
      }
      open={open}
      onOpenChange={handleOpenChange}
    >
      <Collapse open={rows.length > 0}>
        <AccountSwitchSection
          heading={t('auto.components.status.bar.AccountSwitchList.accounts', 'Accounts')}
          targets={rows}
          panelShowsActiveAccount={Boolean(accountLabel) && !chatBilling}
          onOpenSettings={openAccountSettings}
        >
          {rows.map((row) => (
            <AccountSwitchRowItem
              key={row.id}
              label={row.label}
              detail={row.detail}
              active={row.active}
              paused={
                owner.wslHostDistro === null &&
                targetRuntime === 'host' &&
                row.id !== null &&
                ownerUsage.pausedAccounts?.antigravity?.has(row.id)
              }
              disabled={isSwitching || row.current}
              onSelect={(event) => {
                // Keep the menu open while switching so any running-terminal prompt stays in flow.
                event.preventDefault()
                if (!row.current) {
                  void handleSelectAccount(row.id === ANTIGRAVITY_CLI_LOGIN_ID ? null : row.id)
                }
              }}
            >
              {renderRowUsage(row)}
            </AccountSwitchRowItem>
          ))}
        </AccountSwitchSection>
      </Collapse>
      <Collapse open={rows.length === 0}>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={openAccountSettings}>
          {t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
        </DropdownMenuItem>
      </Collapse>
    </ProviderDetailsMenu>
  )
}
