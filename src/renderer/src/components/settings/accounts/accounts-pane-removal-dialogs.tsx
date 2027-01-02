import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  removeClaudeProviderAccount,
  removeCodexProviderAccount
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import type { AccountsPaneSectionModel, RemoveAccountTarget } from './accounts-pane-types'
import { getManagedAccountInlineLabel } from '#shared/agent-accounts/managed-account-display-names'

function removalAccountLabel(
  accounts: readonly { id: string; email: string; displayName?: string }[],
  target: RemoveAccountTarget | null
): string {
  const account = target ? accounts.find((entry) => entry.id === target.id) : undefined
  return account ? getManagedAccountInlineLabel(account) : ''
}

function RemoveAccountDialog({
  open,
  title,
  account,
  description,
  onClose,
  onRemove,
  t
}: {
  open: boolean
  title: string
  account: string
  description: string
  onClose: () => void
  onRemove: () => void
  t: Translate
}): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            <span className="block font-medium text-foreground">{account}</span>
            {description}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
          </Button>
          <Button variant="destructive" onClick={onRemove}>
            {t('auto.components.settings.AccountsPane.699680a328', 'Remove account')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function RemoveAntigravityAccountDialog({
  open,
  account,
  host,
  onClose,
  onRemove
}: {
  open: boolean
  account: string
  host: string
  onClose: () => void
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <RemoveAccountDialog
      open={open}
      title={t('accounts.antigravity.removeTitle', 'Remove Antigravity Account?')}
      account={account}
      description={t(
        'accounts.antigravity.removeDescription',
        'Orca deletes the sign-in it saved for this account on {{host}}. Your Antigravity CLI login stays. If this account is selected, the next Antigravity you start with a Google account uses the Antigravity CLI login.',
        { host }
      )}
      onClose={onClose}
      onRemove={onRemove}
      t={t}
    />
  )
}

export function renderAccountsRemovalDialogs(
  model: AccountsPaneSectionModel,
  removeCodexTarget: RemoveAccountTarget | null,
  removeClaudeTarget: RemoveAccountTarget | null,
  codexChatsStay: boolean,
  t: Translate = translate
): React.JSX.Element {
  const {
    runClaudeAccountAction,
    runCodexAccountAction,
    setRemoveClaudeTarget,
    setRemoveCodexTarget,
    accountOwner,
    accountRuntimeSentenceLabel,
    claudeAccounts,
    codexAccounts
  } = model
  return (
    <>
      <RemoveAccountDialog
        open={removeCodexTarget !== null}
        title={t('auto.components.settings.AccountsPane.0d47394635', 'Remove Codex Account?')}
        account={removalAccountLabel(codexAccounts.accounts, removeCodexTarget)}
        description={
          codexChatsStay
            ? accountOwner.kind === 'environment'
              ? t(
                  'settings.accounts.codexRemoveKeepsChatsOnHost',
                  'Orca deletes this sign-in and its tool logins on {{host}}. Your chats stay.',
                  { host: accountRuntimeSentenceLabel }
                )
              : t(
                  'settings.accounts.codexRemoveKeepsChats',
                  'Orca deletes this sign-in and its tool logins. Your chats stay.'
                )
            : t(
                'settings.accounts.codexRemoveHome',
                "Orca deletes this account's Codex folder on {{host}}, including its sign-in and MCP logins. This cannot be undone. If it is selected, the next Codex you start uses the Codex CLI login.",
                { host: accountRuntimeSentenceLabel }
              )
        }
        onClose={() => setRemoveCodexTarget(null)}
        onRemove={() => {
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
        t={t}
      />
      <RemoveAccountDialog
        open={removeClaudeTarget !== null}
        title={t('auto.components.settings.AccountsPane.63843e37e2', 'Remove Claude Account?')}
        account={removalAccountLabel(claudeAccounts.accounts, removeClaudeTarget)}
        description={t(
          'settings.accounts.claudeRemoveProfile',
          "Orca deletes this account's own Claude folder and the sign-in saved in it on {{host}}. Your Claude CLI login and chat history shared with it stay. If it is selected, the next Claude you start uses the Claude CLI login.",
          { host: accountRuntimeSentenceLabel }
        )}
        onClose={() => setRemoveClaudeTarget(null)}
        onRemove={() => {
          const target = removeClaudeTarget
          if (!target) {
            return
          }
          setRemoveClaudeTarget(null)
          void runClaudeAccountAction(
            `remove:${target.id}`,
            () => removeClaudeProviderAccount(accountOwner, target.id),
            target.runtime
          )
        }}
        t={t}
      />
    </>
  )
}
