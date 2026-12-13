import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '../../../ui/tooltip'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountSummary,
  ManagedDataAccountsState
} from '../../../../../../shared/agent-accounts/managed-account-types'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '../../../ui/dialog'
import { AccountProvider, useAccountFilter } from '../account-provider'
import { AccountRowMoreMenu } from '../account-row-more-menu'
import { joinAccountDetails } from '../scope/accounts-pane-runtime'
import { AccountCard } from '../account-card'
import { SavedAccountList } from '../provider-account-list'

type Snapshot = { opencode?: ManagedDataAccountsState; devin?: ManagedDataAccountsState }

function accountSearchText(account: ManagedDataAccountSummary): string {
  return [account.label, ...account.integrations].join(' ')
}

export function ManagedDataAccountsSection({
  provider,
  target
}: {
  provider: ManagedDataAccountProvider
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const name =
    provider === 'opencode'
      ? t('auto.lib.agent.catalog.e7a4ca5103', 'OpenCode')
      : t('auto.lib.agent.catalog.fc80296033', 'Devin')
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
    void callRuntimeRpc<Snapshot>(requestTarget, 'accounts.listData', undefined, {
      signal: controller.signal
    })
      .then((snapshot) => {
        if (!controller.signal.aborted) {
          setState(snapshot[provider] ?? null)
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      })
    return () => controller.abort()
  }, [provider, environmentId])

  async function refresh(): Promise<void> {
    setPending('refresh')
    setError(null)
    try {
      const snapshot = await callRuntimeRpc<Snapshot>(target, 'accounts.listData')
      setState(snapshot[provider] ?? null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(null)
    }
  }

  async function mutate(action: 'select' | 'remove', accountId: string | null): Promise<void> {
    setPending(action === 'select' ? { select: accountId } : action)
    setError(null)
    try {
      setState(
        await callRuntimeRpc<ManagedDataAccountsState>(target, `accounts.${action}Data`, {
          provider,
          accountId
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(null)
    }
  }

  const addLabel = t('accounts.directory.addProvider', 'Add {{provider}} account', {
    provider: name
  })
  const command = `orca account add --agent ${provider}`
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
    state?.activeAccountId === null
      ? system
      : accounts.find((account) => account.id === state?.activeAccountId)?.label
  const showSystem = state && match(system)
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
        <Dialog onOpenChange={() => setCopied(false)}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DialogTrigger asChild>
                <Button size="icon-sm" variant="ghost-muted-inset" aria-label={addLabel}>
                  <Plus />
                </Button>
              </DialogTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {addLabel}
            </TooltipContent>
          </Tooltip>
          <DialogContent scrollable>
            <DialogHeader>
              <DialogTitle>{addLabel}</DialogTitle>
              <DialogDescription>
                {t(
                  'accounts.managedData.description',
                  'Add accounts by running this command in a terminal on the Orca host. Selection applies to new explicit agent launches on that host; direct SSH relay and Windows-hosted WSL launches use their own credentials.'
                )}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <code className="mr-auto text-xs [overflow-wrap:anywhere]">{command}</code>
                <Button
                  variant="outline"
                  size="toolbar"
                  onClick={() => {
                    void window.api.ui
                      .writeClipboardText(command)
                      .then(() => setCopied(true))
                      .catch((cause: unknown) => setError(String(cause)))
                  }}
                >
                  {copied
                    ? t('accounts.managedData.copied', 'Copied')
                    : t('accounts.managedData.add', 'Copy setup command')}
                </Button>
                <Button
                  variant="ghost-inset"
                  size="toolbar"
                  disabled={busy}
                  onClick={() => void refresh()}
                >
                  {t('accounts.managedData.refresh', 'Refresh accounts')}
                </Button>
              </div>
              {!state && !error && (
                <p className="text-settings-detail text-muted-foreground">
                  {t(
                    'accounts.managedData.upgrade',
                    'If accounts do not appear, update or restart the Orca host.'
                  )}
                </p>
              )}
            </div>

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button>{t('accounts.directory.done', 'Done')}</Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      }
      current={current}
      configured={accounts.length > 0}
      matches={Boolean(
        showSystem || showSetup || accounts.some((account) => match(accountSearchText(account)))
      )}
    >
      {error && (
        <p role="alert" className="py-2 text-settings-detail text-destructive break-words">
          {error}
        </p>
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
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t('accounts.managedData.removeTitle', 'Remove managed account?')}
            </DialogTitle>
            {removing && (
              <p className="text-sm font-medium break-words">
                {joinAccountDetails([name, removing.label])}
              </p>
            )}
            <DialogDescription>
              {t(
                'accounts.managedData.removeDescription',
                'Stop agents using this profile first. Removal deletes its saved credentials and conversation data. Your system login stays unchanged.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRemoveId(null)}>
              {t('accounts.managedData.cancel', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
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
