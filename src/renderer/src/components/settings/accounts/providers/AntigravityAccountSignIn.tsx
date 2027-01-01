import { AntigravityVerificationCallout } from '@/components/provider-accounts/AntigravityVerificationCallout'
import type { AntigravityChatSignInControls } from '@/components/provider-accounts/use-antigravity-chat-sign-in'
import type { AntigravityOtherChatAuthMethod } from '@/components/provider-accounts/use-antigravity-chat-auth'
import { useOnLaterChange } from '@/runtime/provider-accounts/sign-in/use-on-later-change'
import { AntigravityChatSignInFlowPanel } from '@/components/provider-accounts/AntigravityChatSignInFlowPanel'
import { useTranslate } from '@/i18n/use-translate'
import { GoogleSignInDialog, type GoogleSignInChoice } from '../sign-in/GoogleSignInDialog'

export function AntigravityAccountSignIn({
  signIn,
  busy,
  choice,
  otherMethods,
  onPickOther
}: {
  signIn: AntigravityChatSignInControls
  busy: boolean
  choice?: GoogleSignInChoice
  otherMethods: readonly AntigravityOtherChatAuthMethod[]
  onPickOther: (method: AntigravityOtherChatAuthMethod) => void
}) {
  const t = useTranslate()
  return (
    <>
      {signIn.ownFlow && !signIn.startedHere && (
        <div
          className="mb-3 space-y-2 rounded-lg border border-border bg-muted/30 px-3.5 py-3"
          data-account-sign-in=""
        >
          <AntigravityChatSignInFlowPanel
            key={signIn.flow?.flowId}
            signIn={signIn}
            autoFocus={false}
            title={
              <span className="text-sm font-medium">
                {t('accounts.googleSignIn.title', 'Sign in to Antigravity')}
              </span>
            }
          />
          {signIn.alert && (
            <p role="alert" className="text-xs text-destructive">
              {signIn.alert}
            </p>
          )}
        </div>
      )}
      {signIn.verification && !signIn.ownFlow && !signIn.pending ? (
        <div className="mb-3" data-account-sign-in="">
          <AntigravityVerificationCallout
            verification={signIn.verification}
            retryDisabled={busy || signIn.signInDisabled}
            retryError={signIn.requestError}
            onRetry={() => signIn.startForAccount({ retry: true })}
            onDismiss={signIn.dismissError}
          />
        </div>
      ) : null}
      <GoogleSignInDialog
        choice={choice}
        signIn={signIn}
        otherMethods={otherMethods}
        onPickOther={onPickOther}
      />
    </>
  )
}

export function useSignInRefresh(
  signIn: AntigravityChatSignInControls,
  visibleHost: boolean,
  reread: () => Promise<void>
): void {
  // Every sign-in that ends changes what the rows show: agy's new login, or, when cancelled or
  // failed, its current one saved before the sign-in began. 'idle' once the status is read is a
  // first value, so the first sign-in after mount re-reads too.
  const flow = signIn.flow
  const flowEnded = flow !== null && !signIn.signingIn
  const endedFlow = !signIn.known
    ? null
    : flowEnded
      ? `${flow.flowId ?? 'another client'}:${flow.phase}`
      : 'idle'
  // A sign-in signs in the host's agy, not a WSL distro's; a hidden window reads once shown again.
  useOnLaterChange(visibleHost ? endedFlow : null, () => void reread())
}
