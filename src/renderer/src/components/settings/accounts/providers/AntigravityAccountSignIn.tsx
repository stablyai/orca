import { Loader2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { PastedCodeForm } from '../../../provider-accounts/AntigravityChatSignInFlowPanel'
import { AntigravityVerificationCallout } from '../../../provider-accounts/AntigravityVerificationCallout'
import type { AntigravityChatSignInControls } from '../../../provider-accounts/use-antigravity-chat-sign-in'
import { useOnLaterChange } from './use-on-later-change'
import { AccountSignInRow } from '../sign-in/AccountSignInRow'

export function AntigravityAccountSignIn({
  signIn,
  busy,
  profileMode = false
}: {
  signIn: AntigravityChatSignInControls
  busy: boolean
  profileMode?: boolean
}) {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  if (!signIn.ownFlow && !signIn.pending) {
    // Profile retries require a proven target account or an explicit Add (changeAccount) flow.
    const canRetry =
      (!profileMode && signIn.canRetryVerification !== false) ||
      Boolean(signIn.targetAccountId) ||
      signIn.flow?.intent === 'changeAccount'
    return signIn.verification ? (
      <div className="mb-3" data-account-sign-in="">
        <AntigravityVerificationCallout
          verification={signIn.verification}
          retryDisabled={busy || signIn.signInDisabled}
          retryError={signIn.requestError}
          onRetry={canRetry ? () => signIn.startForAccount(false) : undefined}
          onDismiss={signIn.dismissError}
        />
      </div>
    ) : null
  }
  const verifying = signIn.flow?.phase === 'verifying'
  return (
    <AccountSignInRow
      key={signIn.flow?.flowId}
      title={t('accounts.antigravity.signInGoogle', 'Sign in with Google')}
      url={signIn.url}
      onCancel={signIn.cancel}
      cancelDisabled={signIn.pending}
      onLinkUsed={() => input.current?.focus()}
      verifying={verifying}
      codeForm={<PastedCodeForm signIn={signIn} inlineInput={input} verifying={verifying} />}
    />
  )
}

export function useSignInRefresh(
  signIn: AntigravityChatSignInControls,
  visibleHost: boolean,
  reread: () => Promise<void>
) {
  const t = useTranslate()
  // Every sign-in that ends changes what the rows show: agy's new login, or, when cancelled or
  // failed, its current one saved before the sign-in began. 'idle' once the status is read is a
  // first value, so the first sign-in after mount re-reads too.
  const [finishing, setFinishing] = useState(false)
  const flow = signIn.flow
  const flowEnded = flow !== null && !signIn.signingIn
  const endedFlow = !signIn.known
    ? null
    : flowEnded
      ? `${flow.flowId ?? 'another client'}:${flow.phase}`
      : 'idle'
  // A sign-in signs in the host's agy, not a WSL distro's; a hidden window reads once shown again.
  useOnLaterChange(visibleHost ? endedFlow : null, () => {
    if (flow?.phase !== 'signedIn') {
      void reread()
      return
    }
    setFinishing(true)
    void reread().finally(() => setFinishing(false))
  })
  return finishing ? (
    <div className="flex items-center gap-2 px-3 text-sm text-muted-foreground">
      <Loader2 className="size-4 motion-safe:animate-spin" />
      {t('accounts.antigravity.chatVerifying', 'Finishing sign-in…')}
    </div>
  ) : null
}
