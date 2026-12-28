import { useEffect, useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  readAntigravityChatSignInSnapshot,
  readAntigravityChatSignInStarts,
  type AntigravityChatSignInView
} from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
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

const dismissedByHost = new Map<string, string>()
const dismissalListeners = new Set<() => void>()

const hostDismissKey = (host: RuntimeClientTarget): string =>
  host.kind === 'local' ? '' : host.environmentId

const hostSignInRevision = (host: RuntimeClientTarget): number => {
  const snapshot = readAntigravityChatSignInSnapshot(host)
  return snapshot.kind === 'known' ? snapshot.state.revision : -1
}

const promptDismissSignature = (
  host: RuntimeClientTarget,
  prompt: AntigravityChatSignInPrompt,
  view: AntigravityChatSignInView
): string =>
  `${hostSignInRevision(host)}|${readAntigravityChatSignInStarts(host)}|${prompt}|${view.error ?? ''}|${view.flow?.error ?? ''}|${view.flow?.flowId ?? ''}|${view.flow?.phase ?? ''}`

function emitDismissalChange(): void {
  dismissalListeners.forEach((listener) => listener())
}

function subscribeDismissals(listener: () => void): () => void {
  dismissalListeners.add(listener)
  return () => dismissalListeners.delete(listener)
}

function clearDismissedForHost(key: string): void {
  if (dismissedByHost.delete(key)) {
    emitDismissalChange()
  }
}

/** Hides the advisory composer strip on `state.host` until the sign-in state changes or a flow starts. */
export function dismissAntigravityChatSignInStrip(state: NativeChatSignInStripState): void {
  const key = hostDismissKey(state.host)
  const signature = promptDismissSignature(state.host, state.prompt, state.view)
  if (dismissedByHost.get(key) === signature) {
    return
  }
  dismissedByHost.set(key, signature)
  emitDismissalChange()
}

/** agy's Google sign-in a chat on `host` still needs; null for other hosts, or `host` null. Only
 *  Google-method chats use agy's login, though a sign-in already running shows for every chat. */
export function useAntigravityChatSignInStrip(
  host: RuntimeClientTarget | null,
  agent: AgentType,
  sessionActive = false,
  options?: { dismissible?: boolean }
): NativeChatSignInStripState | null {
  const view = useAntigravityChatSignIn(host)
  const method = useAntigravityChatAuthDetection(host)?.method
  const key = host ? hostDismissKey(host) : null
  const dismissedSignature = useSyncExternalStore(subscribeDismissals, () =>
    key === null ? null : (dismissedByHost.get(key) ?? null)
  )
  const prompt = host ? antigravityChatSignInPrompt(view, { sessionActive }) : null
  const signature = host && prompt ? promptDismissSignature(host, prompt, view) : null
  useEffect(() => {
    if (
      key !== null &&
      dismissedSignature !== null &&
      (view.auth === 'signedIn' ||
        prompt === 'signingIn' ||
        (signature !== null && signature !== dismissedSignature))
    ) {
      clearDismissedForHost(key)
    }
  }, [key, dismissedSignature, view.auth, prompt, signature])
  if (!host || prompt === null) {
    return null
  }
  if (options?.dismissible && prompt !== 'signingIn' && dismissedSignature === signature) {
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
export function NativeChatSignInStrip(props: {
  state: NativeChatSignInStripState
  agentLabel: string
  onDismiss?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const auth = useNativeChatAntigravityAuth()
  const { prompt, view, agent, host } = props.state
  const signIn = useAntigravityChatSignInControls({ owner: host, disabled: false })
  const failed = prompt === 'failed'
  const verification = failed ? signIn.verification : null
  const alternatives = antigravityChatAuthAlternatives(auth?.detection ?? null)
  const dismissLabel = t('components.native-chat.dismissDeliveryNotice', 'Dismiss')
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
      onRetry={signIn.start}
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
        <Collapse open={signIn.ownFlow}>
          <AntigravityChatSignInFlowPanel signIn={signIn} title={title} />
        </Collapse>
        <Collapse open={!signIn.ownFlow}>
          <div className="flex min-h-9 items-center gap-3">
            <div className="min-w-0 flex-1">
              {title}
              {subLine}
            </div>
            {/* Another window's sign-in shows only its status here; verification has its own actions. */}
            {prompt === 'signingIn' ? null : (
              <div className="flex shrink-0 items-center gap-1.5">
                {verification ? null : (
                  <NativeChatAntigravitySignInButton
                    auth={auth}
                    alternatives={alternatives}
                    starting={signIn.pending}
                    disabled={signIn.signInDisabled}
                    onSignIn={signIn.start}
                  />
                )}
                {props.onDismiss ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost-muted"
                        size="icon-sm"
                        aria-label={dismissLabel}
                        onClick={props.onDismiss}
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" sideOffset={4}>
                      {dismissLabel}
                    </TooltipContent>
                  </Tooltip>
                ) : null}
              </div>
            )}
          </div>
        </Collapse>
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
