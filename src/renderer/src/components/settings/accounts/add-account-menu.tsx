import { useRef } from 'react'
import { Link, Loader2, Plus, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import {
  signInClaudeAccountOnHost,
  signInCodexAccountOnHost
} from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { AgentIcon } from '../../agent/icons/AgentIcon'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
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
  reveal
}: {
  model: AccountsPaneSectionModel
  reveal: (id: string, focus?: boolean) => void
}) {
  const t = useTranslate()
  const destination = useRef<string | null>(null)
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
  if (pending && !accountAdditionShownInPrompt(pending, accountOwner)) {
    return (
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          void cancelAccountAddition(pending, () =>
            pending === 'codex'
              ? window.api.codexAccounts.cancelPendingLogin()
              : window.api.claudeAccounts.cancelPendingLogin()
          )
        }
      >
        <X />
        {t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
      </Button>
    )
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" disabled={Boolean(pending)}>
          {pending ? <Loader2 className="motion-safe:animate-spin" /> : <Plus />}
          {t('auto.components.settings.AccountsPane.7e9977b560', 'Add account')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (destination.current) {
            event.preventDefault()
            reveal(destination.current, true)
            destination.current = null
          }
        }}
      >
        <DropdownMenuItem
          disabled={unavailable || model.codexAction !== 'idle'}
          onSelect={addCodex}
        >
          <AgentIcon agent="codex" size={16} />
          {getAgentLabel('codex')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={unavailable || model.claudeAction !== 'idle'}
          onSelect={() => addClaude(false)}
        >
          <AgentIcon agent="claude" size={16} />
          {getAgentLabel('claude')}
        </DropdownMenuItem>
        {accountOwner.kind === 'local' && canOfferClaudeSignInLink(accountRuntime.runtime) && (
          <DropdownMenuItem
            disabled={unavailable || model.claudeAction !== 'idle'}
            onSelect={() => addClaude(true)}
          >
            <Link />
            {t('accounts.directory.copyClaude', 'Copy Claude sign-in link')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {(['antigravity', 'opencode', 'devin'] as const).map((agent) => (
          <DropdownMenuItem
            key={agent}
            onSelect={() => {
              destination.current = `accounts-${agent}`
            }}
          >
            <AgentIcon agent={agent} size={16} />
            {getAgentLabel(agent)}…
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
