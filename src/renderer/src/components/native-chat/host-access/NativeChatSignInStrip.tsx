import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { AntigravityChatSignInView } from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import { useAntigravityChatAuthDetection } from '@/runtime/provider-accounts/sign-in/antigravity-chat-auth-detection'
import {
  antigravityChatSignInPrompt,
  isAntigravityGoogleMethod,
  type AntigravityChatSignInPrompt
} from '@/components/provider-accounts/antigravity-chat-runtime-sign-in-policy'
import {
  useAntigravityChatSignIn,
  useAntigravityChatSignInControls
} from '@/components/provider-accounts/use-antigravity-chat-sign-in'
import { AntigravityChatSignInFlowPanel } from '@/components/provider-accounts/AntigravityChatSignInFlowPanel'
import { AntigravityVerificationCallout } from '@/components/provider-accounts/AntigravityVerificationCallout'
import { useNativeChatAntigravityAuth } from '@/components/native-chat/antigravity-auth/native-chat-antigravity-auth'
import {
  NativeChatAntigravityOtherWaysMenu,
  NativeChatAntigravitySignInButton
} from '@/components/native-chat/antigravity-auth/NativeChatAntigravitySignInButton'
import {
  antigravityAuthFailureReason,
  antigravityChatAuthAlternatives
} from '@/components/native-chat/antigravity-auth/antigravity-chat-auth-choices'
import {
  antigravityAuthFailureLead,
  antigravityFoundLine
} from '@/components/native-chat/antigravity-auth/antigravity-auth-words'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NativeChatInstallTile } from './NativeChatInstallTile'

export type NativeChatSignInStripState = {
  prompt: AntigravityChatSignInPrompt
  view: AntigravityChatSignInView
  agent: AgentType
  host: RuntimeClientTarget
}

/** agy's Google sign-in a chat on `host` still needs; null for other hosts, or `host` null. Only
 *  Google-method chats use agy's login, though a sign-in already running shows for every chat. */
export function useAntigravityChatSignInStrip(
  host: RuntimeClientTarget | null,
  agent: AgentType,
  sessionActive = false
): NativeChatSignInStripState | null {
  const view = useAntigravityChatSignIn(host)
  const method = useAntigravityChatAuthDetection(host)?.method
  const prompt = host ? antigravityChatSignInPrompt(view, { sessionActive }) : null
  if (!host || prompt === null) {
    return null
  }
  return prompt === 'signingIn' || isAntigravityGoogleMethod(method)
    ? { prompt, view, agent, host }
    : null
}

export const nativeChatSignInTitle = (agentLabel: string, t: Translate = translate): string =>
  t('components.native-chat.signIn.title', 'Sign in to {{agent}} to start chatting', {
    agent: agentLabel
  })

/** Why sign-in failed, in plain words when another method would get around it. */
function failedLine(view: AntigravityChatSignInView, t: Translate): string {
  if (view.error === null && view.flow?.phase === 'expired') {
    return t('accounts.antigravity.chatExpired', 'Sign-in timed out. Try again.')
  }
  const text = view.error || view.flow?.error || ''
  const reason = antigravityAuthFailureReason({ text })
  // The host's sentence says what to do (a code Google refused, a missing install).
  return reason === 'noSubscription' || reason === 'ineligible'
    ? antigravityAuthFailureLead(reason, t)
    : text || t('accounts.antigravity.chatFailed', 'Sign-in failed. Try again.')
}

/** The install strip's sibling once agy is installed. One main control per state: Sign in with
 *  Google (what else Orca found waits in its menu), or, while this client signs in, the box for
 *  the code Google shows. A refused code returns here with its reason, ready to sign in again. */
const HOST = { runtime: 'host' } as const

export function NativeChatSignInStrip(props: {
  state: NativeChatSignInStripState
  agentLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const auth = useNativeChatAntigravityAuth()
  const { prompt, view, agent, host } = props.state
  const failed = prompt === 'failed'
  const fl = view.flow
  const ver = failed && fl?.phase === 'failed' && Boolean(fl.verificationRequired)
  const ambiguous = ver && !view.targetAccountId && fl.intent !== 'changeAccount'
  const list = useAgyAccountList(host, HOST, { follow: ambiguous, modeOnly: true })
  const prof = !ambiguous || !list.fresh || !list.state || list.state.profileAccounts === true
  const signIn = useAntigravityChatSignInControls({
    owner: host,
    disabled: false,
    profileMode: prof
  })
  const verification = failed ? signIn.verification : null
  const alternatives = antigravityChatAuthAlternatives(auth?.detection ?? null)
  const title = (
    <p className="font-semibold text-foreground">
      {verification
        ? t('accounts.antigravity.verificationTitle', 'Account verification required')
        : nativeChatSignInTitle(props.agentLabel, t)}
    </p>
  )
  const subLine = verification ? (
    <AntigravityVerificationCallout
      compact
      verification={verification}
      retryDisabled={signIn.signInDisabled}
      retryError={signIn.requestError}
      onRetry={signIn.canRetryVerification ? signIn.start : undefined}
      extraAction={
        auth ? (
          <NativeChatAntigravityOtherWaysMenu
            auth={auth}
            alternatives={alternatives}
            disabled={signIn.signInDisabled || signIn.pending}
          />
        ) : null
      }
    />
  ) : failed ? (
    <p role="alert" className="mt-0.5 text-xs text-destructive">
      {failedLine(view, t)}
    </p>
  ) : prompt === 'signingIn' ? (
    <p
      role="status"
      aria-live="polite"
      className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground"
    >
      <LoadingSpinner className="size-3 shrink-0" />
      {signIn.line}
    </p>
  ) : (
    <FoundLine alternatives={alternatives} />
  )
  return (
    <div
      data-native-chat-install="strip"
      className="flex items-start gap-3 rounded-xl border border-input bg-card px-3.5 py-3 text-sm shadow-xs"
    >
      <NativeChatInstallTile agent={agent} failed={false} large={false} />
      <div className="min-w-0 flex-1">
        {signIn.ownFlow ? (
          <AntigravityChatSignInFlowPanel signIn={signIn} title={title} />
        ) : (
          <div className="flex min-h-9 items-center gap-3">
            <div className="min-w-0 flex-1">
              {title}
              {subLine}
            </div>
            {/* Another window's sign-in shows only its status here; verification has its own actions. */}
            {prompt === 'signingIn' || verification ? null : (
              <NativeChatAntigravitySignInButton
                auth={auth}
                alternatives={alternatives}
                starting={signIn.pending}
                disabled={signIn.signInDisabled}
                onSignIn={signIn.start}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function FoundLine({
  alternatives
}: {
  alternatives: ReturnType<typeof antigravityChatAuthAlternatives>
}): React.JSX.Element | null {
  const t = useTranslate()
  const line = antigravityFoundLine(alternatives, t)
  return line ? <p className="mt-0.5 text-xs text-muted-foreground">{line}</p> : null
}
