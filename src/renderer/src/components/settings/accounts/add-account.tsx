import { useEffect } from 'react'
import { nativeChatPreferenceFor } from '#shared/agent-launch/choices/structured-native-chat-launch-route'
import {
  isClaudeProgramMissing,
  isCodexProgramMissing
} from '@/lib/provider-accounts/provider-account-action-errors'
import { signInGettingProgram } from './sign-in/missing-program-sign-in'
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
import { canOfferClaudeSignInLink, withCopiedClaudeLink } from './claude/claude-sign-in-link-menu'
import {
  useAccountAddition,
  cancelAccountAddition,
  stopFetchingProgram,
  trackAccountAddition
} from './sign-in/account-add-cancel-target'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import { getClaudeCliLoginState } from '#shared/agent-accounts/claude/claude-system-default-auth-warning'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { ClaudeRateLimitAccountsState } from '#shared/agent-accounts/managed-account-types'
import { getProviderAccountActiveIdForView } from '../../provider-accounts/provider-account-visibility'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'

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
  /** Codex puts a new account in use by itself. Claude only saves it, so with no other login to use,
   *  switch to it. */
  const putClaudeInUse = async (next: ClaudeRateLimitAccountsState) => {
    const added = next.accounts.filter(
      ({ id }) => !model.claudeAccounts.accounts.some((account) => account.id === id)
    )
    const nothingToUse =
      !getProviderAccountActiveIdForView(next, accountRuntime) &&
      getClaudeCliLoginState({
        runtime: accountRuntime.runtime,
        email: next.systemDefaultEmail,
        systemDefaultNeedsSignIn: next.systemDefaultNeedsSignIn,
        reading: getObservedAccountUsage(model.claudeAccountUsage, {
          accountId: null,
          runtime: accountRuntime.runtime,
          wslDistro: accountRuntime.wslDistro ?? null
        })
      }) === 'missing'
    return added.length !== 1 || !nothingToUse
      ? next
      : // Without the switch it is still a saved account, and the pane says to select it.
        selectClaudeProviderAccount(accountOwner, { ...target, accountId: added[0].id }).catch(
          () => next
        )
  }
  /** Orca's copy and the maker's installer serve this computer, not a WSL distro on it. */
  const withProgram = <T,>(
    { showProgram, signal }: Parameters<Parameters<typeof trackAccountAddition<T>>[3]>[0],
    signIn: () => Promise<T>
  ): Promise<T> =>
    target.runtime === 'wsl'
      ? signIn()
      : signInGettingProgram({
          agent: provider,
          opensAsChat: nativeChatPreferenceFor(model.settings, provider),
          isMissing: provider === 'codex' ? isCodexProgramMissing : isClaudeProgramMissing,
          signIn,
          show: showProgram,
          signal
        })
  // Leaving the page ends the fetch, or a browser would open later by surprise.
  useEffect(() => () => void stopFetchingProgram(provider), [provider])
  const add = () => {
    reveal(`accounts-${provider}`)
    if (addition) {
      return
    }
    if (provider === 'claude') {
      void runClaudeAccountAction('adding', () =>
        trackAccountAddition(provider, accountOwner, accountRuntime, async (progress) => {
          const next = await (remote
            ? signInClaudeAccountOnHost(accountOwner)
            : withProgram(progress, () =>
                withCopiedClaudeLink(
                  linkSupported,
                  window.api.claudeAccounts.add({ ...target, copyLink: linkSupported }),
                  progress.receive
                )
              ))
          return putClaudeInUse(next)
        })
      )
    } else {
      void runCodexAccountAction('adding', () =>
        trackAccountAddition(provider, accountOwner, accountRuntime, (progress) =>
          remote
            ? signInCodexAccountOnHost(accountOwner)
            : withProgram(progress, () =>
                addLocalCodex(target, linkSupported ? progress.receive : undefined)
              )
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
  const row =
    !addition || !here ? null : remote ? (
      hostPrompt
    ) : linkSupported ? (
      <AccountSignInRow title={title} url={addition.url} onCancel={cancel} />
    ) : null
  const button =
    pending && !row ? (
      <span data-cancel-sign-in="">
        <AccountRowActionButton
          className="size-8"
          icon={<X />}
          label={t('accounts.antigravity.chatCancelSignIn', 'Cancel sign-in')}
          onClick={cancel}
        />
      </span>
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
  const signInNew = { start: add, disabled: pending || Boolean(disabledReason) }
  return { button, row, pending, signInNew, otherHostPrompt: here ? null : hostPrompt }
}
