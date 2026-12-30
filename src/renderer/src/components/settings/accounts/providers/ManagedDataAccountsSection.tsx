import { offersOpenCodeProviders } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { useEffect, useState } from 'react'
import { Copy, RefreshCw } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '../../../ui/dropdown-menu'
import { AddAccountDropdown } from '../add-account-dropdown'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountSummary,
  ManagedDataAccountsState
} from '../../../../../../shared/agent-accounts/managed-account-types'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { isSupersededClipboardWriteError } from '@/lib/clipboard/clipboard-write-failure'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '../../../ui/dialog'
import { AccountProvider, useAccountFilter } from '../account-provider'
import { AccountRowMoreMenu } from '../account-row-more-menu'
import { joinAccountDetails } from '../scope/accounts-pane-runtime'
import { AccountCard, AccountCardPlaceholder } from '../account-card'
import type { AccountsPanePaused } from '../accounts-pane-types'
import { SavedAccountList } from '../provider-account-list'

function accountSearchText(account: ManagedDataAccountSummary): string {
  return [account.label, ...account.integrations].join(' ')
}

export function ManagedDataAccountsSection({
  provider,
  target,
  pausedAccounts
}: {
  provider: ManagedDataAccountProvider
  target: RuntimeClientTarget
  /** Present only while automatic switching is on for this owner. */
  pausedAccounts?: AccountsPanePaused
}): React.JSX.Element {
  const t = useTranslate()
  const name =
    provider === 'opencode'
      ? t('auto.lib.agent.catalog.e7a4ca5103', 'OpenCode')
      : provider === 'devin'
        ? t('auto.lib.agent.catalog.fc80296033', 'Devin')
        : t('auto.lib.agent.catalog.muse_label', 'Muse')
  const { query, match } = useAccountFilter(name)
  const [state, setState] = useState<ManagedDataAccountsState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<'refresh' | 'remove' | { select: string | null } | null>(
    null
  )
  const busy = pending !== null
  const selecting = pending && typeof pending === 'object' ? pending.select : undefined
  const [removeId, setRemoveId] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const environmentId = target.kind === 'environment' ? target.environmentId : null

  useEffect(() => {
    const controller = new AbortController()
    const requestTarget: RuntimeClientTarget = environmentId
      ? { kind: 'environment', environmentId }
      : { kind: 'local' }
    void callRuntimeRpc(requestTarget, 'accounts.listData', undefined, {
      signal: controller.signal
    })
      .then((snapshot) => {
        if (!controller.signal.aborted) {
          setState(snapshot[provider] ?? null)
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(errorMessage(cause))
        }
      })
    return () => controller.abort()
  }, [provider, environmentId])

  async function refresh(): Promise<void> {
    setPending('refresh')
    setError(null)
    try {
      const snapshot = await callRuntimeRpc(target, 'accounts.listData')
      setState(snapshot[provider] ?? null)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(null)
    }
  }

  async function mutate(action: 'select' | 'remove', accountId: string | null): Promise<void> {
    setPending(action === 'select' ? { select: accountId } : action)
    setError(null)
    try {
      setState(
        await callRuntimeRpc(target, `accounts.${action}Data`, {
          provider,
          accountId
        })
      )
    } catch (cause) {
      if (provider === 'opencode' && action === 'remove') {
        await refresh()
        if (errorMessage(cause).includes("Another program is still using this account's files.")) {
          setError(
            t(
              'accounts.managedData.removeFilesInUse',
              "Another program is still using this account's files. Close it, then try again."
            )
          )
          return
        }
      }
      setError(errorMessage(cause))
    } finally {
      setPending(null)
    }
  }

  const command = `orca account add --agent ${provider}`
  const setupInstructions = (
    <>
      <code className="text-foreground [overflow-wrap:anywhere]">{command}</code>
      <p>
        {t(
          'accounts.managedData.description',
          'Run this command on the Orca host. Your choice applies to new explicit launches there. Direct SSH relay and Windows-hosted WSL launches use their own credentials.'
        )}
      </p>
    </>
  )
  const system = t('accounts.managedData.system', 'System default')
  const saved = state?.accounts ?? []
  const accounts = saved.map((account) => {
    const duplicate =
      account.label === system ||
      saved.some((other) => other.id !== account.id && other.label === account.label)
    return duplicate
      ? { ...account, label: joinAccountDetails([account.label, account.id.slice(-6)]) }
      : account
  })
  const current =
    accounts.length > 0 && state?.activeAccountId === null
      ? system
      : accounts.find((account) => account.id === state?.activeAccountId)?.label
  const showSystem = state && accounts.length > 0 && match(system)
  const showSetup = !query || match(name)
  const removing = accounts.find((account) => account.id === removeId)

  return (
    <AccountProvider
      id={`accounts-${provider}`}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent={provider} size={16} />
          {name}
        </span>
      }
      name={name}
      count={state ? accounts.length : undefined}
      headerAction={
        <AddAccountDropdown provider={name} onOpenChange={() => setCopied(false)}>
          <div className="w-72 max-w-full space-y-2 px-2 py-2 text-xs text-muted-foreground">
            {setupInstructions}
            {!state && !error && (
              <p>
                {t(
                  'accounts.managedData.upgrade',
                  'If accounts do not appear, update or restart the Orca host.'
                )}
              </p>
            )}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault()
              void window.api.ui
                .writeClipboardText(command)
                .then(() => setCopied(true))
                .catch((cause: unknown) => {
                  if (!isSupersededClipboardWriteError(cause)) {
                    setError(String(cause))
                  }
                })
            }}
          >
            <Copy />
            {copied
              ? t('accounts.managedData.copied', 'Copied')
              : t('accounts.managedData.add', 'Copy setup command')}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={busy}
            onSelect={(event) => {
              event.preventDefault()
              void refresh()
            }}
          >
            <RefreshCw />
            {t('accounts.managedData.refresh', 'Refresh accounts')}
          </DropdownMenuItem>
        </AddAccountDropdown>
      }
      current={
        error && !state ? t('accounts.directory.loadError', 'Could not load accounts') : current
      }
      configured={accounts.length > 0 || Boolean(error)}
      matches={Boolean(showSystem || showSetup)}
      matchedCount={
        query ? accounts.filter((account) => match(accountSearchText(account))).length : undefined
      }
    >
      {!state && !error && (
        <p className="py-2 text-settings-detail text-muted-foreground">
          {t(
            'accounts.managedData.upgrade',
            'If accounts do not appear, update or restart the Orca host.'
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="py-2 text-settings-detail text-destructive break-words">
          {error}
        </p>
      )}
      {state && !accounts.length && !error && (
        <AccountCardPlaceholder>
          <div className="space-y-2">{setupInstructions}</div>
        </AccountCardPlaceholder>
      )}
      <SavedAccountList
        accounts={accounts}
        resetKey={`${provider}:${environmentId ?? 'local'}`}
        t={t}
        getSearchText={accountSearchText}
        renderAccount={(account) => {
          const isActive = state?.activeAccountId === account.id
          const integrations = account.integrations.join(', ')
          const label = joinAccountDetails([name, account.label, integrations])
          return (
            <AccountCard
              key={account.id}
              title={account.label}
              label={label}
              active={isActive}
              paused={pausedAccounts?.isPaused(provider, account.id) === true}
              detail={integrations || undefined}
              onSelect={() => void mutate('select', account.id)}
              selecting={selecting === account.id}
              selectDisabled={busy || isActive}
              actions={
                <AccountRowMoreMenu
                  accountLabel={label}
                  t={t}
                  remove={{
                    label: t('accounts.managedData.remove', 'Remove'),
                    disabled: busy,
                    onRemove: () => setRemoveId(account.id)
                  }}
                />
              }
            />
          )
        }}
      />
      {showSystem && (
        <AccountCard
          title={system}
          label={joinAccountDetails([name, system])}
          active={state.activeAccountId === null}
          onSelect={() => void mutate('select', null)}
          selecting={selecting === null}
          selectDisabled={busy || state.activeAccountId === null}
        />
      )}
      <Dialog
        open={removeId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRemoveId(null)
          }
        }}
      >
        <DialogContent size="confirm" showCloseButton scrollable>
          <DialogHeader>
            <DialogTitle>
              {t('accounts.managedData.removeTitle', 'Remove managed account?')}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                {removing && (
                  <p className="font-medium break-words text-foreground">
                    {joinAccountDetails([name, removing.label])}
                  </p>
                )}
                <p>
                  {provider === 'opencode' ? (
                    <>
                      {t(
                        'accounts.managedData.removeOpenCode',
                        'Running OpenCode chats on this account stop. Your chats stay and continue on another login.'
                      )}
                      {!accounts.some(
                        (account) =>
                          account.id !== removeId &&
                          account.signedOutAt === undefined &&
                          !pausedAccounts?.isPaused(provider, account.id) &&
                          offersOpenCodeProviders(
                            account.integrations,
                            removing?.integrations ?? []
                          )
                      ) && (
                        <>
                          {' '}
                          {t(
                            'accounts.managedData.systemHistory',
                            "OpenCode then saves them in this computer's own history."
                          )}
                        </>
                      )}{' '}
                      {t(
                        'accounts.managedData.removeOpenCodeTerminalHistory',
                        'Conversations from OpenCode terminals on this account are deleted.'
                      )}
                    </>
                  ) : (
                    t(
                      'accounts.managedData.removeDescription',
                      'Stop agents using this profile first. Removal deletes its saved credentials and conversation data. Your system login stays unchanged.'
                    )
                  )}
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setRemoveId(null)}>
              {t('accounts.managedData.cancel', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                const id = removeId
                setRemoveId(null)
                if (id) {
                  void mutate('remove', id)
                }
              }}
            >
              {t('accounts.managedData.remove', 'Remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AccountProvider>
  )
}
