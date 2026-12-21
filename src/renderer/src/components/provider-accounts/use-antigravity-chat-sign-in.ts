import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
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
  readAntigravityChatSignInSnapshot,
  startAntigravityChatSignIn,
  subscribeAntigravityChatSignIns,
  type AntigravityChatSignInView
} from '../../runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import { agyLoginRevisions } from '../../runtime/provider-accounts/sign-in/agy-login-revision-store'
import * as EnvRev from '../../runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  GOOGLE_ACCOUNT_VERIFICATION_HELP,
  GOOGLE_ACCOUNT_VERIFICATION_HELP_HOST,
  GOOGLE_VERIFICATION_CHALLENGE_HOST,
  type AntigravityVerificationTarget
} from '../../../../shared/agent-accounts/antigravity/antigravity-account-verification'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AntigravityChatAuth,
  AntigravityChatSignInState
} from '../../../../shared/agent-accounts/antigravity/antigravity-account-types'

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

type Target = RuntimeClientTarget
type EpEntry = { snapshot: { ep?: string | null } }
type RtOpts = { follow: boolean; modeOnly: boolean; menu: boolean; host: boolean; quiet: boolean }
type RefreshFn = (opts?: { fresh?: boolean; quiet?: boolean }) => unknown
const envEp = new Map<string, number>()
let epMap: Map<string, EpEntry> | null = null
const epOf = (o: Target): string => {
  const e = o.kind === 'environment' ? (envEp.get(o.environmentId) ?? 0) : 0
  const [s, l] = [readAntigravityChatSignInSnapshot(o), agyLoginRevisions.read(o)]
  return `${e}|${s.kind === 'known' ? (s.state.runtimeId ?? '') : ''}|${l.kind === 'known' ? l.state.login : ''}`
}
const envT = (environmentId: string): Target => ({ kind: 'environment', environmentId })
const LOC: Target = { kind: 'local' }
const keyEp = (k: string) => epOf(k[0] === 'e' ? envT(k.slice(4, k.indexOf('|'))) : LOC)
const bump = (i: string) => envEp.set(i, (envEp.get(i) ?? 0) + 1)
const subRt = (fn: () => void): (() => void) => {
  const onEnv = (ids: readonly string[]) => (ids.forEach(bump), fn())
  const offs = [
    agyLoginRevisions.subscribe(fn),
    subscribeAntigravityChatSignIns(fn),
    EnvRev.onRuntimeEnvironmentsRetired(onEnv),
    EnvRev.onRuntimeEnvironmentRevisionsChanged(onEnv)
  ]
  return () => offs.forEach((off) => off())
}
export const agyRt = {
  epoch: epOf,
  nextEp: (o: Target, from?: string) => (from && from !== epOf(o) ? null : epOf(o)),
  watchStale: <T extends EpEntry>(m: Map<string, T>, clr: (e: T) => void) => (
    (epMap = m),
    subRt(() => m.forEach((e, k) => void (e.snapshot.ep && e.snapshot.ep !== keyEp(k) && clr(e))))
  )
}
export function useAgyRt(owner: Target, key: string, f: RtOpts, run: RefreshFn) {
  const { follow, modeOnly, menu, host, quiet } = f
  const active = !modeOnly || follow
  const get = () => (active ? epOf(owner) : '')
  const epoch = useSyncExternalStore(active ? subRt : subscribeToNothing, get, get)
  const rtId = host && !menu ? epoch.slice(0, epoch.lastIndexOf('|')) : null
  const prevRt = useRef(rtId)
  const keyEpVal = modeOnly ? epoch : rtId
  useEffect(() => {
    const rtChg = prevRt.current !== null && rtId !== null && prevRt.current !== rtId
    prevRt.current = rtId
    const q = rtChg || modeOnly
    const need = q ? epMap?.get(key)?.snapshot.ep !== epOf(owner) : !menu
    void (follow && need && run(q ? { quiet: true } : { fresh: true, quiet }))
  }, [follow, modeOnly, menu, quiet, keyEpVal, rtId, owner, key, run])
  return epoch
}

const subscribeToNothing = (): (() => void) => () => {}

const NOT_FOLLOWED: AntigravityChatSignInView = {
  status: 'unknown',
  flow: null,
  auth: 'unknown',
  error: null,
  openFailed: false,
  retryIntent: 'signIn',
  targetAccountId: null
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

/** Share host auth across Settings layouts; auth stays unknown until a chat or sign-in asks the host. */
export type AntigravityChatSignInControls = ReturnType<typeof useAntigravityChatSignInControls>

export function useAntigravityChatSignInControls(props: {
  owner: RuntimeClientTarget
  /** Names the host in a failed read's alert; omitted where no alert shows. */
  label?: string
  disabled: boolean
  profileMode?: boolean
  onStart?: () => void
}) {
  const t = useTranslate()
  const { owner, label, onStart } = props
  const { status, flow, auth, openFailed, ...view } = useAntigravityChatSignIn(owner)
  const [pending, setPending] = useState(false)
  const act = (request: () => Promise<void>): void => {
    setPending(true)
    void request().finally(() => setPending(false))
  }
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
  const retryAccountId =
    action === 'retry' && intent === 'signIn' ? (view.targetAccountId ?? undefined) : undefined
  const line = status === 'known' ? chatSignInLine(flow, auth, openFailed, t) : null
  const verification: AntigravityVerificationTarget | null =
    flow?.phase === 'failed' && flow.verificationRequired
      ? flow.verificationUrl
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
      : null
  const canRetryVerification =
    !props.profileMode || Boolean(view.targetAccountId) || flow?.intent === 'changeAccount'
  const runStart = (changeAccount: boolean, opts?: { openBrowser: false }) => {
    if (!changeAccount && verification && !canRetryVerification) {
      return
    }
    onStart?.()
    const accountId = changeAccount ? undefined : retryAccountId
    const p = opts || accountId ? { ...opts, ...(accountId ? { accountId } : {}) } : undefined
    act(() => startAntigravityChatSignIn(owner, changeAccount ? 'changeAccount' : intent, p))
  }
  return {
    flow,
    known: status === 'known',
    auth: status === 'known' ? auth : 'unknown',
    signingIn: running(flow),
    ownFlow,
    url: ownFlow && flow?.phase === 'waiting' ? (flow.url ?? null) : null,
    line,
    verification,
    canRetryVerification,
    targetAccountId: view.targetAccountId ?? null,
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
    pending,
    copy,
    copyLabel: t('accounts.antigravity.chatCopyLink', 'Copy sign-in link'),
    signInDisabled: props.disabled || pending || status !== 'known' || otherClients(flow),
    recoveryDisabled: props.disabled || pending || otherClients(flow),
    startForAccount: (changeAccount: boolean) => runStart(changeAccount, { openBrowser: false }),
    start: () => runStart(false),
    /** Signs agy in to another Google account; the host saves both logins. */
    addAccount: () => {
      onStart?.()
      act(() => startAntigravityChatSignIn(owner, 'changeAccount'))
    },
    reauthenticate: (accountId: string) => {
      onStart?.()
      act(() => startAntigravityChatSignIn(owner, 'signIn', { accountId }))
    },
    cancel: () => act(() => cancelAntigravityChatSignIn(owner)),
    dismissError: () => clearAntigravityChatSignInError(owner),
    send: (pasted: string, refused: (message: string) => void) =>
      act(async () => {
        const refusal = await completeAntigravityChatSignIn(owner, pasted)
        if (refusal !== null) {
          refused(refusal || failed)
        }
      })
  }
}
