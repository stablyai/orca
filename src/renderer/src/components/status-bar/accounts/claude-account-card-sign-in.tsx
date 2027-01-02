import { useRef, useState } from 'react'
import type React from 'react'
import { signInToClaudeAccount } from '@/lib/provider-accounts/claude-account-sign-in'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { InlineUsageSignInAction } from '../usage/InlineProviderUsage'
import { TriangleAlert } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { uncodedFailureToastText } from '@/runtime/errors/ipc-error'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import {
  getClaudeAccountErrorDescription,
  isClaudeAccountNeedsSignIn
} from '@/lib/provider-accounts/provider-account-action-errors'

/** Runs one account's hidden re-authentication at a time and reloads the rows after it lands. */
export function useClaudeAccountSignIn(
  loadAccounts: () => Promise<unknown>,
  mountedRef: { current: boolean }
): { signingInId: string | null; handleSignIn: (accountId: string) => Promise<void> } {
  const [signingInId, setSigningInId] = useState<string | null>(null)
  const signingInRef = useRef(false)
  const handleSignIn = async (accountId: string): Promise<void> => {
    // Why a ref: the row and its button both sign in, and state lags a double press.
    if (signingInRef.current) {
      return
    }
    signingInRef.current = true
    setSigningInId(accountId)
    await signInThenReload(accountId, loadAccounts, () => {
      signingInRef.current = false
      if (mountedRef.current) {
        setSigningInId(null)
      }
    })
  }
  return { signingInId, handleSignIn }
}

// Why module level: React Compiler skips a hook whose body has try/finally without catch.
async function signInThenReload(
  accountId: string,
  loadAccounts: () => Promise<unknown>,
  settle: () => void
): Promise<void> {
  try {
    if (await signInToClaudeAccount(accountId)) {
      await loadAccounts()
    }
  } finally {
    settle()
  }
}

/** Opens Settings on the Claude accounts section of the host these rows belong to. */
export function useOpenClaudeAccountSettings(
  runtimeTarget: RuntimeClientTarget,
  nativeAccounts: boolean
): () => void {
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  return () => {
    openSettingsTarget({
      pane: 'accounts',
      repoId: null,
      sectionId: 'accounts-claude',
      // Why: without a scope Settings opens on the default host, not the one these rows belong to.
      hostScope: runtimeTarget,
      ...(nativeAccounts ? { intent: 'native-accounts' } : {})
    })
    openSettingsPage()
  }
}

/** The account card's status when the card's account read as signed out: one row with its Sign in button. */
export function claudeAccountCardSignIn({
  compact = false,
  claude,
  target,
  signingInId,
  disabled,
  onSignIn
}: {
  compact?: boolean
  claude: ProviderRateLimits | null
  /** The account the card shows, if any. */
  target: { id: string | null; label: string; needsSignIn?: boolean } | undefined
  signingInId: string | null
  disabled: boolean
  onSignIn: (accountId: string) => void
}): React.ReactNode {
  // Why: the host reports missing-credentials only for a selected account whose own profile has no login.
  const signedOut =
    target?.needsSignIn === true || claude?.usageMetadata?.failureKind === 'missing-credentials'
  const accountId = target?.id
  if (!signedOut || !target || !accountId) {
    return compact && target?.needsSignIn ? <AccountSignedOutNote /> : undefined
  }
  return (
    <ClaudeAccountCardSignedOut
      compact={compact}
      accountLabel={target.label}
      isSigningIn={signingInId === accountId}
      disabled={disabled || signingInId !== null}
      onSignIn={() => onSignIn(accountId)}
    />
  )
}

export function AccountSignedOutNote(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span role="status" className="text-right text-2xs text-muted-foreground">
      {t('auto.components.status.bar.StatusBar.signedOutAccounts', 'Signed out')}
    </span>
  )
}

function ClaudeAccountCardSignedOut({
  compact,
  accountLabel,
  isSigningIn,
  disabled,
  onSignIn
}: {
  compact: boolean
  accountLabel: string
  isSigningIn: boolean
  disabled: boolean
  onSignIn: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const message = t(
    'accounts.claude.usageSignInMessage',
    'This account needs you to sign in again.'
  )
  return (
    <div className="flex items-center justify-between gap-3">
      <div role="status" className="flex min-w-0 items-center gap-1.5" title={message}>
        {!compact && (
          <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-status-warning-text" />
        )}
        <span className="truncate text-[13px] font-medium">
          {t('auto.components.status.bar.StatusBar.signedOutAccounts', 'Signed out')}
        </span>
        <span className="sr-only">{message}</span>
      </div>
      <InlineUsageSignInAction
        accountLabel={accountLabel}
        isSigningIn={isSigningIn}
        disabled={disabled}
        onSignIn={onSignIn}
        showBusyLabel
        filled={!compact}
      />
    </div>
  )
}

/** A failed switch's toast; a refusal for a signed-out account offers Sign in for that account. */
export function toastClaudeSwitchFailure(error: unknown, signIn: () => void): void {
  const [title, words] = uncodedFailureToastText(
    translate('auto.components.settings.AccountsPane.2743cdc0af', 'Claude account update failed.'),
    getClaudeAccountErrorDescription(error)
  )
  toast.error(title, {
    ...words,
    ...(isClaudeAccountNeedsSignIn(error)
      ? {
          duration: 10_000,
          classNames: INLINE_ACTION_CLASS_NAMES,
          action: {
            label: translate('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in'),
            onClick: signIn
          }
        }
      : {})
  })
}
