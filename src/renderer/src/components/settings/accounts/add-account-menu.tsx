import { Link, Loader2, Plus, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { AccountRowActionButton } from './provider-account-list'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import {
  signInClaudeAccountOnHost,
  signInCodexAccountOnHost
} from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { Tooltip, TooltipTrigger, TooltipContent } from '../../ui/tooltip'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem
} from '../../ui/dropdown-menu'
import { canOfferClaudeSignInLink, withCopiedClaudeLink } from './claude/claude-sign-in-link-menu'
import {
  accountAdditionShownInPrompt,
  cancelAccountAddition,
  trackAccountAddition
} from './sign-in/account-add-cancel-target'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

export function AddAccountMenu({
  model,
  provider,
  reveal
}: {
  model: AccountsPaneSectionModel
  provider: 'claude' | 'codex'
  reveal: (id: string) => void
}) {
  const t = useTranslate()
  const { accountOwner, accountRuntime, runClaudeAccountAction, runCodexAccountAction } = model
  const target = { runtime: accountRuntime.runtime, wslDistro: accountRuntime.wslDistro }
  const pending =
    model.codexAction === 'adding' ? 'codex' : model.claudeAction === 'adding' ? 'claude' : null
  const unavailable = model.wslCapabilitiesLoading || model.accountRuntimeUnavailable
  const addClaude = (copyLink: boolean) => {
    reveal('accounts-claude')
    void runClaudeAccountAction('adding', () =>
      trackAccountAddition('claude', accountOwner, () =>
        accountOwner.kind === 'environment'
          ? signInClaudeAccountOnHost(accountOwner)
          : withCopiedClaudeLink(copyLink, window.api.claudeAccounts.add({ ...target, copyLink }))
      )
    )
  }
  const addCodex = () => {
    reveal('accounts-codex')
    void runCodexAccountAction('adding', () =>
      trackAccountAddition('codex', accountOwner, () =>
        accountOwner.kind === 'environment'
          ? signInCodexAccountOnHost(accountOwner)
          : window.api.codexAccounts.add(target)
      )
    )
  }
  if (pending === provider && !accountAdditionShownInPrompt(pending, accountOwner)) {
    return (
      <AccountRowActionButton
        className="size-8"
        icon={<X />}
        label={t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
        onClick={() =>
          void cancelAccountAddition(pending, () =>
            pending === 'codex'
              ? window.api.codexAccounts.cancelPendingLogin()
              : window.api.claudeAccounts.cancelPendingLogin()
          )
        }
      />
    )
  }
  const copy =
    provider === 'claude' &&
    accountOwner.kind === 'local' &&
    canOfferClaudeSignInLink(accountRuntime.runtime)
  const label = t('accounts.directory.addProvider', 'Add {{provider}} account', {
    provider: getAgentLabel(provider)
  })
  const disabled =
    Boolean(pending) ||
    unavailable ||
    (provider === 'codex' ? model.codexAction : model.claudeAction) !== 'idle'
  const button = (
    <Button
      size="icon-sm"
      variant="ghost-muted-inset"
      aria-label={label}
      disabled={disabled}
      onClick={copy ? undefined : () => (provider === 'codex' ? addCodex() : addClaude(false))}
    >
      {pending === provider ? <Loader2 className="motion-safe:animate-spin" /> : <Plus />}
    </Button>
  )
  const trigger = (
    <Tooltip>
      <TooltipTrigger asChild>
        {copy ? <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger> : button}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
  if (!copy) {
    return trigger
  }
  return (
    <DropdownMenu modal={false}>
      {trigger}
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={disabled} onSelect={() => addClaude(false)}>
          {t('accounts.directory.signInClaude', 'Sign in with Claude')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={disabled} onSelect={() => addClaude(true)}>
          <Link />
          {t('accounts.directory.copyClaude', 'Copy Claude sign-in link')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
