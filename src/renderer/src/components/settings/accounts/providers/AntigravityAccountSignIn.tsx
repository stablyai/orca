import { useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { PastedCodeForm } from '../../../provider-accounts/AntigravityChatSignInFlowPanel'
import { AntigravityVerificationCallout } from '../../../provider-accounts/AntigravityVerificationCallout'
import type { AntigravityChatSignInControls } from '../../../provider-accounts/use-antigravity-chat-sign-in'
import { AccountSignInRow } from '../sign-in/AccountSignInRow'

export function AntigravityAccountSignIn({
  signIn,
  busy
}: {
  signIn: AntigravityChatSignInControls
  busy: boolean
}) {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  if (!signIn.ownFlow && !signIn.pending) {
    return signIn.verification ? (
      <div className="mb-3" data-account-sign-in="">
        <AntigravityVerificationCallout
          verification={signIn.verification}
          retryDisabled={busy || signIn.signInDisabled}
          retryError={signIn.requestError}
          onRetry={() => signIn.startForAccount(false)}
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
