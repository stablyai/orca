import { useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  getProviderAccountsOwnerKey,
  REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS,
  removeClaudeProviderAccount,
  removeCodexProviderAccount
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ClaudeAccountRemovalInspection } from '../../../../../shared/agent-accounts/managed-account-types'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import type { AccountsPaneSectionModel, RemoveAccountTarget } from './accounts-pane-types'
import { getManagedAccountInlineLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { formatBytes } from '../../../../../shared/text/format-bytes'

type ClaudeRemovalInspectionResult = ClaudeAccountRemovalInspection | { status: 'unsupported-host' }

async function inspectClaudeProviderAccountRemoval(
  target: RuntimeClientTarget,
  accountId: string
): Promise<ClaudeRemovalInspectionResult> {
  try {
    return target.kind === 'environment'
      ? await callRuntimeRpc<ClaudeAccountRemovalInspection>(
          target,
          'accounts.inspectClaudeRemoval',
          { accountId },
          { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
        )
      : await window.api.claudeAccounts.inspectRemoval({ accountId })
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      return { status: 'unsupported-host' }
    }
    return { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) }
  }
}

function removalAccountLabel(
  accounts: readonly { id: string; email: string; displayName?: string }[],
  target: RemoveAccountTarget | null
): string {
  const account = target ? accounts.find((entry) => entry.id === target.id) : undefined
  return account ? getManagedAccountInlineLabel(account) : ''
}

function claudeCheckboxLabel(
  inspection: ClaudeRemovalInspectionResult | null,
  sizeLabel: string | null,
  t: Translate
): string {
  if (inspection === null) {
    return t(
      'settings.accounts.claudeRemoveDeleteHistoryMeasuring',
      "Also delete this account's own conversations (measuring…)"
    )
  }
  if (sizeLabel) {
    return t(
      'settings.accounts.claudeRemoveDeleteHistoryWithSize',
      "Also permanently delete this account's own conversations ({{size}})",
      { size: sizeLabel }
    )
  }
  return t(
    'settings.accounts.claudeRemoveDeleteHistoryUnavailable',
    "Also delete this account's own conversations (size unavailable)"
  )
}

function ClaudeAccountRemovalDialog({
  model,
  target,
  t
}: {
  model: AccountsPaneSectionModel
  target: RemoveAccountTarget | null
  t: Translate
}): React.JSX.Element {
  const {
    runClaudeAccountAction,
    setRemoveClaudeTarget,
    accountOwner,
    accountRuntimeSentenceLabel,
    claudeAccounts
  } = model
  const requestKey = target ? `${getProviderAccountsOwnerKey(accountOwner)}:${target.id}` : null
  const [inspectionState, setInspectionState] = useState<{
    key: string
    result: ClaudeRemovalInspectionResult
  } | null>(null)
  const [deleteHistoryForKey, setDeleteHistoryForKey] = useState<string | null>(null)
  const deleteHistory = requestKey !== null && deleteHistoryForKey === requestKey
  const inspection =
    requestKey && inspectionState?.key === requestKey ? inspectionState.result : null

  useEffect(() => {
    if (!target || !requestKey) {
      return
    }
    let cancelled = false
    void inspectClaudeProviderAccountRemoval(accountOwner, target.id).then((result) => {
      if (!cancelled) {
        setInspectionState({ key: requestKey, result })
      }
    })
    return () => {
      cancelled = true
    }
  }, [accountOwner, requestKey, target])

  const hasOwnHistory = inspection?.status === 'measured' && inspection.ownHistoryFileCount > 0
  const sizeLabel = hasOwnHistory ? formatBytes(inspection.ownHistoryBytes) : null
  const unsupportedHost = inspection?.status === 'unsupported-host'

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && setRemoveClaudeTarget(null)}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.settings.AccountsPane.63843e37e2', 'Remove Claude Account?')}
          </DialogTitle>
          <DialogDescription>
            <span className="block font-medium text-foreground">
              {removalAccountLabel(claudeAccounts.accounts, target)}
            </span>
            {unsupportedHost
              ? t(
                  'settings.accounts.claudeRemoveUnsupportedHost',
                  'Update Orca on {{host}} to remove Claude accounts without deleting their conversations.',
                  { host: accountRuntimeSentenceLabel }
                )
              : t(
                  'settings.accounts.claudeRemoveKeepHistory',
                  "Orca deletes this account's saved sign-in on {{host}} and keeps its conversations on disk. Shared chat history stays untouched. If it is selected, the next Claude you start uses System default.",
                  { host: accountRuntimeSentenceLabel }
                )}
          </DialogDescription>
        </DialogHeader>
        {!unsupportedHost && (
          <div className="rounded-md border border-border bg-muted/40 px-3 py-2.5 text-xs">
            {inspection?.status === 'measured' && !hasOwnHistory ? (
              <p className="text-muted-foreground">
                {t(
                  'settings.accounts.claudeRemoveNoSeparateHistory',
                  'This account has no separate conversations on disk. Shared chat history stays untouched.'
                )}
              </p>
            ) : (
              <label
                htmlFor="claude-remove-delete-history"
                className="flex cursor-pointer items-start gap-2.5"
              >
                <Checkbox
                  id="claude-remove-delete-history"
                  className="mt-0.5"
                  checked={deleteHistory}
                  disabled={!hasOwnHistory}
                  onCheckedChange={(checked) =>
                    setDeleteHistoryForKey(checked === true && requestKey ? requestKey : null)
                  }
                />
                <span className="space-y-0.5">
                  <span
                    className={
                      hasOwnHistory ? 'block text-foreground' : 'block text-muted-foreground'
                    }
                  >
                    {claudeCheckboxLabel(inspection, sizeLabel, t)}
                  </span>
                  <span className="block text-muted-foreground">
                    {inspection?.status === 'unavailable'
                      ? inspection.reason
                      : t(
                          'settings.accounts.claudeRemoveSharedHistoryNote',
                          'Shared chat history in System default stays untouched.'
                        )}
                  </span>
                </span>
              </label>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setRemoveClaudeTarget(null)}>
            {t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
          </Button>
          <Button
            variant={deleteHistory ? 'destructive' : 'default'}
            disabled={unsupportedHost}
            onClick={() => {
              if (!target) {
                return
              }
              const shouldDeleteHistory = deleteHistory && hasOwnHistory
              setRemoveClaudeTarget(null)
              void runClaudeAccountAction(
                `remove:${target.id}`,
                () =>
                  removeClaudeProviderAccount(accountOwner, target.id, {
                    deleteHistory: shouldDeleteHistory
                  }),
                target.runtime
              )
            }}
          >
            {deleteHistory && sizeLabel
              ? t('settings.accounts.claudeRemoveAndDeleteButton', 'Remove and delete {{size}}', {
                  size: sizeLabel
                })
              : t('auto.components.settings.AccountsPane.699680a328', 'Remove account')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function renderAccountsRemovalDialogs(
  model: AccountsPaneSectionModel,
  removeCodexTarget: RemoveAccountTarget | null,
  removeClaudeTarget: RemoveAccountTarget | null,
  t: Translate = translate
): React.JSX.Element {
  const {
    runCodexAccountAction,
    setRemoveCodexTarget,
    accountOwner,
    accountRuntimeSentenceLabel,
    codexAccounts
  } = model
  return (
    <>
      <Dialog
        open={removeCodexTarget !== null}
        onOpenChange={(open) => !open && setRemoveCodexTarget(null)}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              {t('auto.components.settings.AccountsPane.0d47394635', 'Remove Codex Account?')}
            </DialogTitle>
            <DialogDescription>
              <span className="block font-medium text-foreground">
                {removalAccountLabel(codexAccounts.accounts, removeCodexTarget)}
              </span>
              {t(
                'settings.accounts.codexRemoveHome',
                "Orca deletes this account's Codex folder on {{host}}, including its sign-in and MCP logins. This cannot be undone. If it is selected, the next Codex you start uses System default.",
                { host: accountRuntimeSentenceLabel }
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveCodexTarget(null)}>
              {t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const target = removeCodexTarget
                if (!target) {
                  return
                }
                setRemoveCodexTarget(null)
                void runCodexAccountAction(
                  `remove:${target.id}`,
                  () => removeCodexProviderAccount(accountOwner, target.id),
                  target.runtime
                )
              }}
            >
              {t('auto.components.settings.AccountsPane.699680a328', 'Remove account')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ClaudeAccountRemovalDialog model={model} target={removeClaudeTarget} t={t} />
    </>
  )
}
