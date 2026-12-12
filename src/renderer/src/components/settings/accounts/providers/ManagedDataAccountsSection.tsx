import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useEffect, useState } from 'react'
import { SetupCommand } from './SetupCommand'
import { Trash2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../../../../../shared/agent-accounts/managed-account-types'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '../../../ui/dialog'
import { ProviderSection } from '../ProviderSection'
import { AccountCard } from '../account-card'
import { AccountRowActionButton, SavedAccountList } from '../provider-account-list'

type Snapshot = { opencode?: ManagedDataAccountsState; devin?: ManagedDataAccountsState }

export function ManagedDataAccountsSection({
  provider,
  target
}: {
  provider: ManagedDataAccountProvider
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const [state, setState] = useState<ManagedDataAccountsState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [removeId, setRemoveId] = useState<string | null>(null)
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
    setBusy(true)
    setError(null)
    try {
      const snapshot = await callRuntimeRpc<Snapshot>(target, 'accounts.listData')
      setState(snapshot[provider] ?? null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function mutate(action: 'select' | 'remove', accountId: string | null): Promise<void> {
    setBusy(true)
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
      setBusy(false)
    }
  }

  const command = `orca account add --agent ${provider}`
  return (
    <ProviderSection
      id={`accounts-${provider}`}
      icon={<AgentIcon agent={provider} size={18} />}
      status={
        state
          ? (state.accounts.find((account) => account.id === state.activeAccountId)?.label ??
            t('accounts.managedData.system', 'System default'))
          : t('accounts.statusUnavailable', 'Status unavailable')
      }
      error={error ? t('accounts.checkFailed', 'Account check failed') : null}
      add={{}}
      title={
        provider === 'opencode'
          ? t('auto.lib.agent.catalog.e7a4ca5103', 'OpenCode')
          : t('auto.lib.agent.catalog.fc80296033', 'Devin')
      }
    >
      <div className="space-y-2 py-2">
        <p className="text-settings-detail text-muted-foreground">
          {t(
            'accounts.managedData.setup',
            'Run on the selected host, then refresh. Direct SSH and Windows-hosted WSL use their own logins.'
          )}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <SetupCommand command={command} />
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              void refresh()
            }}
          >
            {t('accounts.refresh', 'Refresh')}
          </Button>
        </div>
        {!state && !error && (
          <p className="text-xs text-muted-foreground">
            {t(
              'accounts.managedData.upgrade',
              'If accounts do not appear, update or restart the Orca host.'
            )}
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      {state && (
        <div data-settings-row="" className="space-y-2 py-3">
          <AccountCard
            title={t('accounts.managedData.system', 'System default')}
            active={state.activeAccountId === null}
            onSelect={() => {
              void mutate('select', null)
            }}
            selectDisabled={busy || state.activeAccountId === null}
          />
          <SavedAccountList
            accounts={state.accounts}
            resetKey={`${provider}:${environmentId ?? 'local'}`}
            t={t}
            getSearchText={(account) =>
              [account.label, ...account.integrations].filter(Boolean).join(' ')
            }
            renderAccount={(account) => {
              const isActive = state.activeAccountId === account.id
              const integrations = account.integrations.join(', ')
              return (
                <AccountCard
                  key={account.id}
                  title={account.label}
                  active={isActive}
                  detail={
                    integrations ? <span className="truncate">{integrations}</span> : undefined
                  }
                  onSelect={() => {
                    void mutate('select', account.id)
                  }}
                  selectDisabled={busy || isActive}
                  actions={
                    <AccountRowActionButton
                      icon={<Trash2 className="size-3.5" />}
                      label={t('accounts.managedData.remove', 'Remove')}
                      disabled={busy}
                      destructive
                      onClick={(event) => {
                        event.stopPropagation()
                        setRemoveId(account.id)
                      }}
                    />
                  }
                />
              )
            }}
          />
        </div>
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
            <DialogDescription>
              {t(
                'accounts.managedData.removeDescription',
                'Stop agents using this profile first. Removal deletes its saved credentials and conversation data. Your system login stays unchanged.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveId(null)}>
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
    </ProviderSection>
  )
}
