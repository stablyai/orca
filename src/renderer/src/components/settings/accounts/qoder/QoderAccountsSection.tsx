import { useCallback, useEffect, useState } from 'react'
import { Loader2, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import type {
  QoderManagedAccountSummary,
  QoderRateLimitAccountsState
} from '../../../../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { QODER_LOGIN_CANCELLED_MESSAGE } from '../../../../../../shared/agent-accounts/qoder/qoder-auth-errors'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { ACCOUNTS_SECTION_IDS, getAccountsQoderSearchEntries } from '../accounts-search'
import { formatAccountTimestamp } from '../scope/accounts-pane-runtime'
import { QoderLoginLinkNotice } from './QoderLoginLinkNotice'
import { QoderUsageSummary } from './QoderUsageSummary'
import { QoderAccountDialogs } from './QoderAccountDialogs'

type QoderAccountAction =
  | 'idle'
  | 'adding'
  | `select:${string}`
  | `reauth:${string}`
  | `remove:${string}`

const EMPTY_STATE: QoderRateLimitAccountsState = { accounts: [], activeAccountId: null }

export function QoderAccountsSection(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const qoderRateLimits = useAppStore((s) => s.rateLimits.qoder)
  const refreshQoderRateLimits = useAppStore((s) => s.refreshQoderRateLimits)
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const [state, setState] = useState<QoderRateLimitAccountsState>(EMPTY_STATE)
  const [action, setAction] = useState<QoderAccountAction>('idle')
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [renameTarget, setRenameTarget] = useState<QoderManagedAccountSummary | null>(null)
  const [removeTarget, setRemoveTarget] = useState<QoderManagedAccountSummary | null>(null)

  const loadAccounts = useCallback(async (): Promise<void> => {
    try {
      setState(await window.api.qoderAccounts.list())
    } catch (error) {
      toast.error(t('accounts.qoder.loadFailed', 'Could not load Qoder accounts.'), {
        description: error instanceof Error ? error.message : String(error)
      })
    }
  }, [t])

  useEffect(() => {
    void loadAccounts()
  }, [loadAccounts])

  const runAction = async (
    nextAction: QoderAccountAction,
    operation: () => Promise<QoderRateLimitAccountsState>
  ): Promise<void> => {
    setAction(nextAction)
    try {
      recordFeatureInteraction('usage-tracking')
      const next = await operation()
      setState(next)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!message.includes(QODER_LOGIN_CANCELLED_MESSAGE)) {
        toast.error(t('accounts.qoder.actionFailed', 'Qoder account action failed.'), {
          description: message
        })
      }
      await loadAccounts()
    } finally {
      setAction('idle')
    }
  }

  const handleRefresh = async (): Promise<void> => {
    setIsRefreshing(true)
    try {
      await Promise.all([loadAccounts(), refreshQoderRateLimits()])
    } finally {
      setIsRefreshing(false)
    }
  }

  const systemDefault = state.systemDefault
  const systemActive = state.activeAccountId === null
  const isBusy = action !== 'idle'
  const systemSubtitle = systemDefault?.loggedIn
    ? [
        systemDefault.email,
        systemDefault.username && !systemDefault.email ? systemDefault.username : null,
        systemDefault.userType
      ]
        .filter(Boolean)
        .join(' · ')
    : t(
        'accounts.qoder.systemDefaultEmpty',
        'Uses your local ~/.qoder sign-in (run `qodercli login` to sign in).'
      )

  return (
    <div key="qoder-accounts" id={ACCOUNTS_SECTION_IDS.qoder} className="scroll-mt-6">
      <QoderAccountDialogs
        renameTarget={renameTarget}
        removeTarget={removeTarget}
        busy={isBusy}
        onCloseRename={() => setRenameTarget(null)}
        onConfirmRename={async (accountId, displayName) => {
          setRenameTarget(null)
          await runAction(`select:${accountId}`, () =>
            window.api.qoderAccounts.rename({ accountId, displayName })
          )
        }}
        onCloseRemove={() => setRemoveTarget(null)}
        onConfirmRemove={async (accountId) => {
          setRemoveTarget(null)
          await runAction(`remove:${accountId}`, () =>
            window.api.qoderAccounts.remove({ accountId })
          )
        }}
      />
      <SettingsGroup
        title={
          <span className="flex items-center gap-2">
            <AgentIcon agent="qoder" size={16} />
            {t('accounts.qoder.title', 'Qoder')}
          </span>
        }
        description={
          <>
            <span className="block">
              {t(
                'accounts.qoder.description',
                'Optional. Orca can use your normal Qoder CLI login; add accounts to switch quickly and track credit usage in Orca.'
              )}
            </span>
            <span className="block">
              {t(
                'accounts.qoder.isolationNote',
                'Each managed account keeps its own isolated QODER_CONFIG_DIR on this device.'
              )}
            </span>
          </>
        }
        action={
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t('accounts.qoder.refresh', 'Refresh Qoder accounts and usage')}
                disabled={isRefreshing || isBusy}
                onClick={() => void handleRefresh()}
              >
                {isRefreshing ? (
                  <Loader2 className="animate-spin text-muted-foreground" />
                ) : (
                  <RefreshCw className="text-muted-foreground" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('accounts.qoder.refresh', 'Refresh Qoder accounts and usage')}
            </TooltipContent>
          </Tooltip>
        }
      >
        <SearchableSetting
          title={t('accounts.qoder.accountsHeading', 'Qoder accounts')}
          description={t(
            'accounts.qoder.accountsDescription',
            'Manage which Qoder account Orca uses for chats, terminals, and live credit usage.'
          )}
          keywords={getAccountsQoderSearchEntries().flatMap((entry) => [
            entry.title,
            entry.description ?? '',
            ...(entry.keywords ?? [])
          ])}
          className="space-y-3 py-3"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <Label>{t('auto.components.settings.AccountsPane.94d351af4a', 'Accounts')}</Label>
              <p className="text-xs text-muted-foreground">
                {t(
                  'accounts.qoder.activeHint',
                  'Select an account to use for new Qoder sessions and live usage polling.'
                )}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="outline"
                size="xs"
                onClick={() => void runAction('adding', () => window.api.qoderAccounts.add())}
                disabled={isBusy}
              >
                {action === 'adding' ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Plus className="size-3" />
                )}
                {t('auto.components.settings.AccountsPane.7e9977b560', 'Add account')}
              </Button>
              {action === 'adding' ? (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => void window.api.qoderAccounts.cancelPendingLogin()}
                >
                  <X />
                  {t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
                </Button>
              ) : null}
            </div>
          </div>

          <QoderLoginLinkNotice />
          <QoderUsageSummary limits={qoderRateLimits} />

          <div className="space-y-2">
            <button
              type="button"
              onClick={() =>
                void runAction('select:system', () =>
                  window.api.qoderAccounts.select({ accountId: null })
                )
              }
              disabled={isBusy || systemActive}
              className={`flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2.5 text-left transition-colors ${
                systemActive
                  ? 'border-foreground/20 bg-accent/15'
                  : 'border-border/70 hover:border-border hover:bg-accent/8'
              } disabled:cursor-default disabled:opacity-100`}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">
                    {t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')}
                  </span>
                  {systemActive ? (
                    <Badge variant="outline" className="shrink-0">
                      {t('auto.components.settings.AccountsPane.e74831fb6b', 'Active')}
                    </Badge>
                  ) : null}
                  {systemDefault?.loggedIn ? (
                    <Badge variant="secondary" className="shrink-0">
                      {t('accounts.qoder.signedInBadge', 'Signed in')}
                    </Badge>
                  ) : null}
                </div>
                <span className="truncate text-[11px] text-muted-foreground">{systemSubtitle}</span>
              </div>
            </button>

            {state.accounts.length === 0 ? (
              <div className="rounded-md border border-dashed border-border/70 px-3 py-4 text-xs text-muted-foreground">
                {t(
                  'accounts.qoder.emptyManagedAccounts',
                  'No managed Qoder accounts yet. Orca uses your system default ~/.qoder login until you add an account here.'
                )}
              </div>
            ) : (
              state.accounts.map((account) => {
                const isActive = state.activeAccountId === account.id
                const isReauthing = action === `reauth:${account.id}`
                const isRemoving = action === `remove:${account.id}`
                return (
                  <div
                    key={account.id}
                    className={`flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2.5 text-left transition-colors ${
                      isActive
                        ? 'border-foreground/20 bg-accent/15'
                        : 'border-border/70 hover:border-border hover:bg-accent/8'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-3 max-md:flex-col max-md:items-start">
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(`select:${account.id}`, () =>
                            window.api.qoderAccounts.select({ accountId: account.id })
                          )
                        }
                        disabled={isBusy || isActive}
                        className="flex min-w-0 flex-1 flex-col gap-0.5 text-left disabled:cursor-default"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-sm font-medium">
                            {getManagedAccountPrimaryLabel(account)}
                          </span>
                          {account.userType ? (
                            <Badge variant="secondary" className="shrink-0">
                              {account.userType}
                            </Badge>
                          ) : null}
                          {isActive ? (
                            <Badge variant="outline" className="shrink-0">
                              {t('auto.components.settings.AccountsPane.e74831fb6b', 'Active')}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground max-sm:flex-wrap">
                          {account.displayName ? (
                            <>
                              <span className="min-w-0 truncate">{account.email}</span>
                              <span className="shrink-0 opacity-50">•</span>
                            </>
                          ) : null}
                          <span className="shrink-0">
                            {formatAccountTimestamp(account.lastAuthenticatedAt, intlLocale)}
                          </span>
                        </div>
                      </button>
                      <div className="flex shrink-0 items-center justify-end gap-1 max-md:w-full max-md:flex-wrap">
                        <Button
                          variant="ghost-muted"
                          size="xs"
                          onClick={(event) => {
                            event.stopPropagation()
                            setRenameTarget(account)
                          }}
                          disabled={isBusy}
                        >
                          <Pencil className="size-3" />
                          {t('accounts.qoder.rename', 'Rename')}
                        </Button>
                        <Button
                          variant="ghost-muted"
                          size="xs"
                          onClick={(event) => {
                            event.stopPropagation()
                            void runAction(`reauth:${account.id}`, () =>
                              window.api.qoderAccounts.reauthenticate({ accountId: account.id })
                            )
                          }}
                          disabled={isBusy}
                        >
                          {isReauthing ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <RefreshCw className="size-3" />
                          )}
                          {t('auto.components.settings.AccountsPane.8a0f870153', 'Re-authenticate')}
                        </Button>
                        <Button
                          variant="ghost-destructive"
                          size="xs"
                          onClick={(event) => {
                            event.stopPropagation()
                            setRemoveTarget(account)
                          }}
                          disabled={isBusy}
                        >
                          {isRemoving ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <Trash2 className="size-3" />
                          )}
                          {t('auto.components.settings.AccountsPane.db209ee572', 'Remove')}
                        </Button>
                      </div>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </SearchableSetting>
      </SettingsGroup>
    </div>
  )
}
