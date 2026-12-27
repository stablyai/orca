import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore
} from 'react'
import { toast } from 'sonner'
import { useNativeChatViewGuard } from '../pane/ownership/native-chat-view-memory'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { callAntigravityChatAuthConfig } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import {
  readAntigravityChatAuthDetection,
  refreshAntigravityChatAuthDetection,
  refreshAntigravityChatAuthDetectionAt,
  useAntigravityChatAuthDetection
} from '@/runtime/provider-accounts/sign-in/antigravity-chat-auth-detection'
import {
  readAntigravityChatSignInSnapshot,
  startAntigravityChatSignIn,
  subscribeAntigravityChatSignIns
} from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { openAntigravitySignInSettings } from '@/components/provider-accounts/open-antigravity-sign-in-settings'
import { useAntigravityChatSignIn } from '@/components/provider-accounts/use-antigravity-chat-sign-in'
import { antigravityChatAuthMethodLabel } from '@/components/provider-accounts/AntigravityChatAuthMethodItems'
import { isAntigravityGoogleMethod } from '@/components/provider-accounts/antigravity-chat-runtime-sign-in-policy'
import type { AntigravityChatAuthConfig } from '../../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AntigravityChatAuthDetection } from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { ANTIGRAVITY_CHAT_KEY_AND_ADC_AUTH_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type Method = AntigravityChatAuthConfig['method']
/** Gemini Enterprise needs a project and location, which only Settings collects. */
export type AntigravitySwitchableMethod = Exclude<Method, 'oauth-business'>

/** An Antigravity chat's host. */
export type NativeChatAntigravityAuthTarget = {
  host: RuntimeClientTarget
  /** This chat runs on agy's own home; API key and Agent Platform apply, Enterprise stays on new chats. */
  ownLogin: boolean
}

/** How an Antigravity chat signs in, and one-click ways to change it. */
export type NativeChatAntigravityAuth = NativeChatAntigravityAuthTarget & {
  detection: AntigravityChatAuthDetection | null
  /** The host takes the Gemini API key and gcloud methods. */
  keyAndAdc: boolean
  /** The method being applied; every switch control waits while one is. */
  switching: Method | null
  switchTo: (method: AntigravitySwitchableMethod) => void
  signInWithGoogle: () => void
  openSettings: () => void
  refresh: () => void
}

/** Exported for fixtures; chats use the provider below. */
export const NativeChatAntigravityAuthContext = createContext<NativeChatAntigravityAuth | null>(
  null
)

/** Null outside an Antigravity chat. */
export function useNativeChatAntigravityAuth(): NativeChatAntigravityAuth | null {
  return useContext(NativeChatAntigravityAuthContext)
}

/** Signs agy in with Google, keeping the saved method. */
const GOOGLE_SIGN_IN = 'google-sign-in'
type AuthAction = AntigravitySwitchableMethod | typeof GOOGLE_SIGN_IN

/** Applies `method` on the host and says how it went; never rejects. */
async function applyAntigravityChatAuthMethod(
  target: RuntimeClientTarget,
  method: AntigravitySwitchableMethod,
  t: Translate
): Promise<void> {
  try {
    // Keep a saved project and location across switches, as detection does; Enterprise's
    // project is its license's, not one gcloud should use.
    const current = await callAntigravityChatAuthConfig(target)
    if (current?.method === method) {
      return
    }
    const saved = current?.method === 'oauth-business' ? null : current
    await callAntigravityChatAuthConfig(target, {
      method,
      ...(saved?.gcpProject ? { gcpProject: saved.gcpProject } : {}),
      ...(saved?.gcpLocation ? { gcpLocation: saved.gcpLocation } : {})
    })
    let detection = readAntigravityChatAuthDetection(target)
    if (
      method === 'oauth-personal' &&
      !detection?.googleSignIn.personal &&
      !detection?.gateway?.available
    ) {
      await refreshAntigravityChatAuthDetection(target, { force: true })
      detection = readAntigravityChatAuthDetection(target)
    }
    const gateway = Boolean(detection?.gateway?.available)
    // agy without a Google login or configured gateway has nothing to use until it signs in.
    if (method === 'oauth-personal' && !detection?.googleSignIn.personal && !gateway) {
      await startAntigravityChatSignIn(target, 'signIn')
    } else {
      toast.success(
        t('components.native-chat.antigravityAuth.switched', 'Antigravity now uses {{method}}.', {
          method: antigravityChatAuthMethodLabel(method, t, { gateway }) ?? method
        })
      )
    }
  } catch (cause) {
    toast.error(
      cause instanceof Error && cause.message
        ? cause.message
        : t(
            'components.native-chat.antigravityAuth.switchFailed',
            "Orca couldn't change how Antigravity signs in. Try again."
          )
    )
  }
  void refreshAntigravityChatAuthDetection(target, { force: true })
}

/** Offers detections on the chat's host; null keeps every surface quiet (other agents). */
export function NativeChatAntigravityAuthProvider({
  target,
  children
}: {
  target: NativeChatAntigravityAuthTarget | null
  children: React.ReactNode
}): React.JSX.Element {
  const hostProp = target?.host ?? null
  const ownLogin = target?.ownLogin === true
  const t = useTranslate()
  // Callers rebuild the target each render; one per host keeps the context value steady.
  const shown = hostProp !== null
  const environmentId = hostProp?.kind === 'environment' ? hostProp.environmentId : null
  const host = useMemo(
    (): RuntimeClientTarget | null =>
      !shown
        ? null
        : environmentId === null
          ? { kind: 'local' }
          : { kind: 'environment', environmentId },
    [shown, environmentId]
  )
  const detection = useAntigravityChatAuthDetection(host)
  const keyAndAdc =
    useStructuredAgentSessionHostCapabilityState(
      host,
      ANTIGRAVITY_CHAT_KEY_AND_ADC_AUTH_RUNTIME_CAPABILITY
    ) === 'supported'
  // Kept with the chat tab: a view released mid-switch returns still switching, so it can't start another.
  const [switching, setSwitching, readSwitching] = useNativeChatViewGuard<Method | null>(
    'antigravity-auth-switch',
    null
  )

  const apply = useCallback(
    (target: RuntimeClientTarget, action: AuthAction): Promise<void> => {
      if (readSwitching() !== null) {
        return Promise.resolve()
      }
      setSwitching(action === GOOGLE_SIGN_IN ? 'oauth-personal' : action)
      const done =
        action === GOOGLE_SIGN_IN
          ? startAntigravityChatSignIn(target, 'signIn')
          : applyAntigravityChatAuthMethod(target, action, t)
      return done.then(() => setSwitching(null))
    },
    [t, readSwitching, setSwitching]
  )

  // A sign-in or a method saved elsewhere (Settings, another client) changes what's detected.
  useAntigravityChatSignIn(host)
  // Panes with no Antigravity host (every other agent's) skip the store's publications.
  const signInRevision = useSyncExternalStore(
    host ? subscribeAntigravityChatSignIns : subscribeToNothing,
    () => {
      const snapshot = host ? readAntigravityChatSignInSnapshot(host) : null
      return snapshot?.kind === 'known' ? snapshot.state.revision : -1
    }
  )
  useEffect(() => {
    if (host) {
      refreshAntigravityChatAuthDetectionAt(host, signInRevision)
    }
  }, [host, signInRevision])

  const value = useMemo((): NativeChatAntigravityAuth | null => {
    if (!host) {
      return null
    }
    return {
      host,
      ownLogin,
      detection,
      keyAndAdc,
      switching,
      switchTo: (method) => void apply(host, method),
      // Without a detection (older host, first read out) the saved method is unknown: only sign in.
      signInWithGoogle: () =>
        void apply(
          host,
          !detection?.method || isAntigravityGoogleMethod(detection.method)
            ? GOOGLE_SIGN_IN
            : 'oauth-personal'
        ),
      openSettings: () => openAntigravitySignInSettings(host),
      refresh: () => void refreshAntigravityChatAuthDetection(host, { force: true })
    }
  }, [host, ownLogin, detection, keyAndAdc, switching, apply])

  return (
    <NativeChatAntigravityAuthContext value={value}>{children}</NativeChatAntigravityAuthContext>
  )
}
