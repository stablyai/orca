import { useRef } from 'react'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { Plus, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { AccountRowActionButton } from './provider-account-list'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import {
  signInClaudeAccountOnHost,
  signInCodexAccountOnHost
} from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { AccountSignInRow } from './sign-in/AccountSignInRow'
import { HostAccountSignInPrompt } from './sign-in/HostAccountSignInPrompt'
import { ClaudePastedCodeForm } from './claude/ClaudePastedCodeForm'
import { canOfferClaudeSignInLink, withCopiedClaudeLink } from './claude/claude-sign-in-link-menu'
import {
  useAccountAddition,
  cancelAccountAddition,
  revealAccountAdditionCodeForm,
  setAccountAdditionVerifyingCode,
  trackAccountAddition
} from './sign-in/account-add-cancel-target'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

type ReceiveLink = (url: string) => void

async function addLocalCodex(
  target: Parameters<typeof window.api.codexAccounts.add>[0],
  receive?: ReceiveLink
) {
  const api = window.api.codexAccounts
  if (!receive) {
    return api.add(target)
  }
  const unsubscribe = api.onPendingLoginUrlChanged((url) => {
    if (url) {
      unsubscribe()
      receive(url)
    }
  })
  try {
    return await api.add({ ...target, copyLink: true })
  } finally {
    unsubscribe()
  }
}

export function useAddAccount(
  model: AccountsPaneSectionModel,
  provider: 'claude' | 'codex',
  reveal: (id: string) => void
) {
  const t = useTranslate()
  const codeInputRef = useRef<HTMLInputElement>(null)
  const { accountOwner, accountRuntime, runClaudeAccountAction, runCodexAccountAction } = model
  const target = { runtime: accountRuntime.runtime, wslDistro: accountRuntime.wslDistro }
  const action = provider === 'codex' ? model.codexAction : model.claudeAction
  const addition = useAccountAddition(provider)
  const remote = accountOwner.kind === 'environment'
  const here = remote
    ? addition?.target.kind === 'environment' &&
      addition.target.environmentId === accountOwner.environmentId
    : addition?.target.kind === 'local' &&
      addition.runtime.runtime === target.runtime &&
      addition.runtime.wslDistro?.toLowerCase() === target.wslDistro?.toLowerCase()
  const linkSupported =
    provider === 'claude'
      ? canOfferClaudeSignInLink(target.runtime)
      : target.runtime === 'wsl' || !isWindowsUserAgent()
  const cancel = () =>
    void cancelAccountAddition(provider, () =>
      provider === 'codex'
        ? window.api.codexAccounts.cancelPendingLogin()
        : window.api.claudeAccounts.cancelPendingLogin()
    )
  const add = () => {
    reveal(`accounts-${provider}`)
    if (addition) {
      return
    }
    if (provider === 'claude') {
      void runClaudeAccountAction('adding', () =>
        trackAccountAddition(
          provider,
          accountOwner,
          accountRuntime,
          (receive, receiveCodeUrl, browserUrlMissing) => {
            if (remote) {
              return signInClaudeAccountOnHost(accountOwner)
            }
            const signIn = window.api.claudeAccounts.add({ ...target, copyLink: linkSupported })
            if (linkSupported) {
              void window.api.claudeAccounts
                .waitForPastedCodeSignInLink()
                .then(receiveCodeUrl, () => receiveCodeUrl(null))
            }
            return withCopiedClaudeLink(linkSupported, signIn, receive, browserUrlMissing)
          }
        )
      )
    } else {
      void runCodexAccountAction('adding', () =>
        trackAccountAddition(provider, accountOwner, accountRuntime, (receive) =>
          remote
            ? signInCodexAccountOnHost(accountOwner)
            : addLocalCodex(target, linkSupported ? receive : undefined)
        )
      )
    }
  }
  const pending = Boolean(addition) || action === 'adding'
  const disabledReason = model.wslCapabilitiesLoading
    ? t('accounts.directory.checkWsl', 'Checking WSL availability…')
    : model.accountRuntimeUnavailable
      ? t('accounts.directory.noWsl', 'WSL is unavailable on this host.')
      : action !== 'idle' && !pending
        ? t('accounts.directory.busy', 'Wait for the account update to finish.')
        : undefined
  const title =
    provider === 'codex'
      ? t('accounts.directory.signInCodex', 'Sign in with Codex')
      : t('accounts.directory.signInClaude', 'Sign in with Claude')
  const hostPrompt = remote ? (
    <HostAccountSignInPrompt
      owner={accountOwner}
      provider={provider}
      hostLabel={model.accountRuntimeSentenceLabel}
    />
  ) : null
  const codeUrl = provider === 'claude' ? (addition?.codeUrl ?? null) : null
  const openUrl = addition?.url ?? (addition?.browserUrlMissing ? codeUrl : null)
  const showClaudeCodeForm = Boolean(addition?.showCodeForm && codeUrl)
  const row =
    !addition || !here ? null : remote ? (
      hostPrompt
    ) : linkSupported ? (
      <AccountSignInRow
        title={title}
        url={openUrl}
        copyUrl={codeUrl ?? openUrl}
        verifying={addition.verifyingCode}
        onCancel={cancel}
        onLinkCopied={codeUrl ? () => revealAccountAdditionCodeForm('claude') : undefined}
        onLinkUsed={
          codeUrl
            ? () => {
                if (openUrl === codeUrl) {
                  revealAccountAdditionCodeForm('claude')
                }
                requestAnimationFrame(() => codeInputRef.current?.focus())
              }
            : undefined
        }
        codeStepTitle={
          provider === 'claude'
            ? t('accounts.directory.claudeCode', 'Enter the code from Claude')
            : undefined
        }
        codeForm={
          showClaudeCodeForm ? (
            <ClaudePastedCodeForm
              inputRef={codeInputRef}
              verifying={addition.verifyingCode}
              onSubmitting={() => setAccountAdditionVerifyingCode('claude', true)}
              onSubmitFailed={() => setAccountAdditionVerifyingCode('claude', false)}
              onCancel={cancel}
            />
          ) : undefined
        }
      />
    ) : null
  const button =
    pending && !row ? (
      <AccountRowActionButton
        className="size-8"
        icon={<X />}
        label={t('accounts.antigravity.chatCancelSignIn', 'Cancel sign-in')}
        onClick={cancel}
      />
    ) : (
      <AccountRowActionButton
        className="size-8"
        icon={<Plus className="size-4" />}
        disabled={Boolean(disabledReason)}
        label={
          disabledReason ??
          (row
            ? title
            : t('accounts.directory.addProvider', 'Add {{provider}} account', {
                provider: getAgentLabel(provider)
              }))
        }
        onClick={add}
      />
    )
  return { button, row, pending, otherHostPrompt: here ? null : hostPrompt }
}
