import { useEffect, useState, useSyncExternalStore } from 'react'
import { translate } from '../../i18n/i18n'
import { useTranslate, type Translate } from '../../i18n/use-translate'
import { hostCopyCodeText } from '@/lib/host-copy/host-copy-text'
import { useClipboardTextCopyFeedback } from '../../hooks/clipboard/use-clipboard-text-copy-feedback'
import {
  antigravityChatSignInRunning as running,
  cancelAntigravityChatSignIn,
  clearAntigravityChatSignInError,
  completeAntigravityChatSignIn,
  observeAntigravityChatSignIn,
  readAntigravityChatSignIn,
  startAntigravityChatSignIn,
  subscribeAntigravityChatSignIns,
  type AntigravityChatSignInView
} from '../../runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import {
  GOOGLE_ACCOUNT_VERIFICATION_HELP,
  GOOGLE_ACCOUNT_VERIFICATION_HELP_HOST,
  GOOGLE_VERIFICATION_CHALLENGE_HOST,
  type AntigravityVerificationTarget
} from '#shared/agent-accounts/antigravity/antigravity-account-verification'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AntigravityChatAuth,
  AntigravityChatSignInState
} from '#shared/agent-accounts/antigravity/antigravity-account-types'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

/** A running flow another client started: the host tells only its starter the id. */
const otherClients = (flow: AntigravityChatSignInState | null): boolean =>
  running(flow) && flow.flowId === null

/** Progress of a sign-in flow; signed-in or signed-out state shows in the status badge instead. */
export function chatSignInLine(
  flow: AntigravityChatSignInState | null,
  auth: AntigravityChatAuth,
  openFailed: boolean,
  t: Translate = translate
): string | null {
  if (otherClients(flow)) {
    return t('accounts.antigravity.chatOtherWindow', 'Sign-in is in progress in another window.')
  }
  switch (flow?.phase) {
    case 'starting':
      return t('accounts.antigravity.chatStarting', 'Starting sign-in…')
    case 'waiting':
      return openFailed
        ? t('accounts.antigravity.chatOpenFailed', 'Copy the link and open it in your browser.')
        : t(
            'accounts.antigravity.chatFinishInBrowser',
            'Finish in your browser, then paste the code.'
          )
    case 'verifying':
      return t('accounts.antigravity.chatVerifying', 'Finishing sign-in…')
    // A settled flow only stands in until the host answers whether it is signed in.
    case 'cancelled':
      return auth === 'unknown'
        ? t('accounts.antigravity.chatCancelled', 'Sign-in cancelled.')
        : null
    case 'expired':
      return auth === 'unknown'
        ? t('accounts.antigravity.chatExpired', 'Sign-in timed out. Try again.')
        : null
    case 'failed':
    case 'signedIn':
    case undefined:
      return null
  }
}

type SignInAction = 'retry' | 'changeAccount' | 'signIn'

function signInAction(
  flow: AntigravityChatSignInState | null,
  auth: AntigravityChatAuth,
  error: string | null
): SignInAction {
  if (
    error ||
    flow?.phase === 'failed' ||
    flow?.phase === 'cancelled' ||
    flow?.phase === 'expired'
  ) {
    return 'retry'
  }
  return auth === 'signedIn' ? 'changeAccount' : 'signIn'
}

const NOT_FOLLOWED: AntigravityChatSignInView = {
  status: 'unknown',
  flow: null,
  auth: 'unknown',
  error: null,
  openFailed: false,
  retryIntent: 'signIn'
}

export function useAntigravityChatSignIn(
  owner: RuntimeClientTarget | null
): AntigravityChatSignInView {
  const shown = owner !== null
  const environmentId = owner?.kind === 'environment' ? owner.environmentId : null
  useEffect(
    () =>
      shown
        ? observeAntigravityChatSignIn(
            environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }
          )
        : undefined,
    [shown, environmentId]
  )
  const read = (): AntigravityChatSignInView =>
    owner ? readAntigravityChatSignIn(owner) : NOT_FOLLOWED
  // Panes that follow no host (every non-Antigravity chat) skip this store's publications.
  return useSyncExternalStore(
    shown ? subscribeAntigravityChatSignIns : subscribeToNothing,
    read,
    read
  )
}

function resolveVerificationTarget(
  flow: AntigravityChatSignInState | null
): AntigravityVerificationTarget | null {
  if (flow?.phase !== 'failed' || !flow.verificationRequired) {
    return null
  }
  return flow.verificationUrl
    ? {
        kind: 'verify',
        href: flow.verificationUrl,
        host: GOOGLE_VERIFICATION_CHALLENGE_HOST
      }
    : {
        kind: 'help',
        href: GOOGLE_ACCOUNT_VERIFICATION_HELP,
        host: GOOGLE_ACCOUNT_VERIFICATION_HELP_HOST
      }
}

type SignInAttempt =
  | { starting: AbortController }
  | { flowId: string }
  | { rejected: AntigravityChatSignInView }
  | null

function getAttemptStatus(
  attempt: SignInAttempt,
  snapshot: AntigravityChatSignInView
): { starting: boolean; accepted: string | null; awaiting: boolean; startedHere: boolean } {
  const { flow, awaitingFlowId } = snapshot
  if (attempt === null) {
    return { starting: false, accepted: null, awaiting: false, startedHere: false }
  }
  if ('starting' in attempt) {
    return { starting: true, accepted: null, awaiting: false, startedHere: true }
  }
  if ('rejected' in attempt) {
    return {
      starting: false,
      accepted: null,
      awaiting: false,
      startedHere: attempt.rejected === snapshot
    }
  }
  const accepted = attempt.flowId
  const awaiting = accepted === awaitingFlowId
  const startedHere =
    awaiting ||
    (flow?.flowId === accepted && flow.phase !== 'signedIn' && flow.phase !== 'cancelled')
  return { starting: false, accepted, awaiting, startedHere }
}

/** Share host auth across Settings layouts; auth stays unknown until a chat or sign-in asks the host. */
export type AntigravityChatSignInControls = ReturnType<typeof useAntigravityChatSignInControls>

export function useAntigravityChatSignInControls(props: {
  owner: RuntimeClientTarget
  /** Names the host in a failed read's alert; omitted where no alert shows. */
  label?: string
  disabled: boolean
  openBrowser?: boolean
  onStart?: () => void
}) {
  const t = useTranslate()
  const { owner, label, onStart, openBrowser = true } = props
  const snapshot = useAntigravityChatSignIn(owner)
  const { status, flow, auth, openFailed, ...view } = snapshot
  const [pending, setPending] = useState(false)
  const [attempt, setAttempt] = useState<SignInAttempt>(null)
  const act = (request: () => Promise<void>): void => {
    setPending(true)
    void request().finally(() => setPending(false))
  }
  const begin = (
    kind: 'signIn' | 'changeAccount',
    options: { retry?: boolean; signInAgain?: boolean }
  ): void => {
    onStart?.()
    const starting = new AbortController()
    setAttempt({ starting })
    act(async () => {
      const flowId = await startAntigravityChatSignIn(owner, kind, {
        ...options,
        openBrowser,
        signal: starting.signal
      })
      if (!starting.signal.aborted) {
        const result = readAntigravityChatSignIn(owner)
        setAttempt(flowId ? { flowId } : result.error !== null ? { rejected: result } : null)
      }
    })
  }
  const { starting, accepted, awaiting, startedHere } = getAttemptStatus(attempt, snapshot)
  const cancel = (): void => act(() => cancelAntigravityChatSignIn(owner))
  const dismissError = (): void => clearAntigravityChatSignInError(owner)
  const copy = useClipboardTextCopyFeedback(flow?.url ?? '')
  const failed = t('accounts.antigravity.chatFailed', 'Sign-in failed. Try again.')
  const error = view.error === null ? null : view.error || failed
  const copyFailed = t('accounts.antigravity.chatCopyFailed', 'Could not copy the link.')
  const readFailed =
    label === undefined
      ? null
      : t('accounts.antigravity.chatReadFailed', 'Could not check the sign-in on {{host}}.', {
          host: label
        })
  const ownFlow = running(flow) && flow.flowId !== null
  const action = signInAction(flow, auth, error)
  const intent = action === 'retry' ? view.retryIntent : action
  const line = status === 'known' ? chatSignInLine(flow, auth, openFailed, t) : null
  const verification = resolveVerificationTarget(flow)
  return {
    flow,
    known: status === 'known',
    auth: status === 'known' ? auth : 'unknown',
    signingIn: running(flow),
    ownFlow,
    /** These controls began the latest sign-in and haven't left it. */
    startedHere,
    starting,
    url: ownFlow && flow?.phase === 'waiting' ? (flow.url ?? null) : null,
    /** Google's page was opened for the user, so the code is the next step. */
    browserOpened: ownFlow && !openFailed && openBrowser && startedHere && !starting,
    line,
    verification,
    requestError: error,
    alert:
      error ??
      (status === 'readFailed' ? readFailed : null) ??
      (flow?.phase === 'failed'
        ? (hostCopyCodeText(flow.errorCode, t) ?? flow.error ?? failed)
        : flow?.phase === 'expired'
          ? t('accounts.antigravity.chatExpired', 'Sign-in timed out. Try again.')
          : null) ??
      (copy.status === 'failed' ? copyFailed : null),
    action,
    pending: pending || awaiting,
    copy,
    copyLabel: t('accounts.antigravity.chatCopyLink', 'Copy sign-in link'),
    signInDisabled:
      props.disabled || pending || awaiting || status !== 'known' || otherClients(flow),
    recoveryDisabled: props.disabled || pending || awaiting || otherClients(flow),
    startForAccount: ({ changeAccount = false, retry = false } = {}) => {
      begin(changeAccount ? 'changeAccount' : intent, { retry })
    },
    start: () => begin(intent, { retry: action === 'retry' }),
    /** Signs agy in again on an existing or expired Google account; the host saves both logins. */
    addAccount: () => begin('changeAccount', { signInAgain: true }),
    cancel,
    dismissError,
    leave: () => {
      setAttempt(null)
      if (attempt && 'starting' in attempt) {
        attempt.starting.abort()
      } else if (accepted !== null && (awaiting || ownFlow)) {
        act(() => cancelAntigravityChatSignIn(owner, accepted))
      } else {
        dismissError()
      }
    },
    send: (pasted: string, refused: (message: string) => void) =>
      act(async () => {
        const refusal = await completeAntigravityChatSignIn(owner, pasted)
        if (refusal !== null) {
          refused(refusal || failed)
        }
      })
  }
}
