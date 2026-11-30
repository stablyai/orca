import React, { useEffect, useState } from 'react'
import type { QoderRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { hostSystemDefaultUsageId } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { isQoderUsageSignInRequired } from '../../../../../shared/agent-accounts/qoder/qoder-auth-errors'
import type {
  InactiveAccountUsage,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'
import { InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { AccountSwitchSection } from './AccountSwitchList'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { AccountUsageGauge } from './AccountUsageGauge'

const EMPTY_INACTIVE_QODER_ACCOUNTS: InactiveAccountUsage[] = []

type QoderSwitchTarget = {
  id: string | null
  name: string
  detail: string | null
  active: boolean
}

type QoderSwitcherMenuProps = {
  qoder: ProviderRateLimits
  asSubmenu?: boolean
  triggerContent?: React.ReactNode
}

export function QoderSwitcherMenu({
  qoder,
  asSubmenu = false,
  triggerContent
}: QoderSwitcherMenuProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [accountsState, setAccountsState] = useState<QoderRateLimitAccountsState | null>(null)
  const [isSwitching, setIsSwitching] = useState(false)
  const inactiveQoderAccounts = useAppStore(
    (s) => s.rateLimits.inactiveQoderAccounts ?? EMPTY_INACTIVE_QODER_ACCOUNTS
  )
  const fetchInactiveQoderAccountUsage = useAppStore((s) => s.fetchInactiveQoderAccountUsage)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)

  useEffect(() => {
    if (!open) {
      return
    }
    let cancelled = false
    void window.api.qoderAccounts
      .list()
      .then((state) => {
        if (!cancelled) {
          setAccountsState(state)
        }
      })
      .catch(() => {})
    void fetchInactiveQoderAccountUsage()
    return () => {
      cancelled = true
    }
  }, [open, fetchInactiveQoderAccountUsage])

  const activeAccountId = accountsState?.activeAccountId ?? null
  const systemDefault = accountsState?.systemDefault
  const systemLabel =
    systemDefault?.email ||
    systemDefault?.username ||
    t('auto.components.status.bar.StatusBar.c676918adc', 'System default')
  const systemDetail = systemDefault?.loggedIn
    ? systemDefault.userType
      ? `${t('auto.components.status.bar.StatusBar.c676918adc', 'System default')} · ${systemDefault.userType}`
      : t('auto.components.status.bar.StatusBar.c676918adc', 'System default')
    : t('accounts.qoder.systemNotSignedIn', 'Not signed in')

  const targets: QoderSwitchTarget[] = accountsState
    ? [
        {
          id: null,
          name: systemLabel,
          detail: systemDetail,
          active: activeAccountId === null
        },
        ...accountsState.accounts.map((account) => ({
          id: account.id,
          name: getManagedAccountPrimaryLabel(account),
          detail:
            [account.displayName ? account.email : null, account.userType]
              .filter(Boolean)
              .join(' · ') || null,
          active: activeAccountId === account.id
        }))
      ]
    : []

  const activeTarget = targets.find((target) => target.active)
  const signInRequired = qoder.status === 'error' && isQoderUsageSignInRequired(qoder)

  const handleSelectAccount = async (accountId: string | null): Promise<void> => {
    setIsSwitching(true)
    try {
      const next = await window.api.qoderAccounts.select({ accountId })
      setAccountsState(next)
    } finally {
      setIsSwitching(false)
    }
  }

  return (
    <ProviderDetailsMenu
      provider={qoder}
      asSubmenu={asSubmenu}
      triggerContent={triggerContent}
      ariaLabel={t(
        'accounts.qoder.openDetailsAndSwitcher',
        'Open Qoder details and account switcher'
      )}
      variant="account"
      usageSignInHint={
        signInRequired
          ? t('accounts.qoder.usageSignInMessage', 'Open Settings → Accounts to sign in to Qoder.')
          : undefined
      }
      accountLabel={
        accountsState
          ? (activeTarget?.name ??
            t('auto.components.status.bar.StatusBar.c676918adc', 'System default'))
          : undefined
      }
      open={open}
      onOpenChange={setOpen}
    >
      {accountsState ? (
        <AccountSwitchSection
          heading={t('auto.components.status.bar.AccountSwitchList.accounts', 'Accounts')}
          targets={targets}
          panelShowsActiveAccount={!signInRequired}
          onOpenSettings={() => {
            setOpen(false)
            openSettingsTarget({
              pane: 'accounts',
              repoId: null,
              sectionId: 'accounts-qoder'
            })
            openSettingsPage()
          }}
        >
          {targets.map((target) => {
            const usageId = target.id ?? hostSystemDefaultUsageId('qoder')
            const inactiveUsage = usageId
              ? inactiveQoderAccounts.find((entry) => entry.accountId === usageId)
              : null
            return (
              <AccountSwitchRowItem
                key={target.id ?? 'system'}
                label={target.name}
                detail={target.detail}
                active={target.active}
                disabled={isSwitching || target.active}
                onSelect={(event) => {
                  event.preventDefault()
                  if (!target.active) {
                    void handleSelectAccount(target.id)
                  }
                }}
              >
                {target.active ? (
                  <AccountUsageGauge limits={qoder} isFetching={qoder.status === 'fetching'} />
                ) : inactiveUsage?.isFetching && !inactiveUsage.rateLimits ? (
                  <InlineUsageSkeleton />
                ) : inactiveUsage?.rateLimits ? (
                  <AccountUsageGauge
                    limits={inactiveUsage.rateLimits}
                    isFetching={inactiveUsage.isFetching}
                  />
                ) : null}
              </AccountSwitchRowItem>
            )
          })}
        </AccountSwitchSection>
      ) : null}
    </ProviderDetailsMenu>
  )
}
