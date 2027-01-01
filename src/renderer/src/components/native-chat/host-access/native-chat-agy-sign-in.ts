import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAntigravityChatSignIn } from '@/components/provider-accounts/use-antigravity-chat-sign-in'
import { isAntigravityGoogleMethod } from '@/components/provider-accounts/antigravity-chat-runtime-sign-in-policy'
import { useAntigravityChatAuthDetection } from '@/runtime/provider-accounts/sign-in/antigravity-chat-auth-detection'
import {
  antigravityChatSignInRunning,
  readAntigravityChatAuthVersion,
  startAntigravityChatSignIn,
  subscribeAntigravityChatSignIns
} from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import type { AntigravityChatAuth } from '#shared/agent-accounts/antigravity/antigravity-account-types'
import type { AgentSessionAccountKind } from '#shared/agent-session/failures/agent-session-availability'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { AntigravityChatAuthDetection } from '#shared/rpc-contract/accounts/antigravity-accounts-params'
import { useNativeChatViewState } from '../pane/ownership/native-chat-view-memory'
import type { NativeChatSignIn } from './native-chat-host-setup'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

function hasVerifiedAntigravityCredentials(
  auth: AntigravityChatAuth,
  detection: AntigravityChatAuthDetection | null
): boolean {
  if (detection?.method === 'gemini-api-key') {
    return detection.apiKey.available
  }
  if (detection?.method === 'agent-platform') {
    return detection.adc.available && Boolean(detection.adc.project)
  }
  return auth === 'signedIn'
}

/** Signs agy in from the chat where its own login serves it: on agy's home (`system`), or on a
 *  Google method. The sign-in strip then shows Google's link and takes the code; once signed in
 *  or switched in any thread or Settings, existing sign-in failure notices report signed in. */
export function useNativeChatAgySignIn(
  agent: string,
  account: AgentSessionAccountKind | undefined,
  target: RuntimeClientTarget,
  failure?: unknown,
  failureRows = 0
): NativeChatSignIn | null {
  const antigravity = agent === 'antigravity'
  const detection = useAntigravityChatAuthDetection(antigravity ? target : null)
  const savedAccountSelected = useAppStoreKey(
    'rateLimits',
    (rateLimits) =>
      antigravity &&
      target.kind === 'local' &&
      rateLimits.antigravityTarget?.runtime !== 'wsl' &&
      (rateLimits.antigravityAccounts?.some((entry) => entry.selected) ?? false)
  )
  const method = detection?.method
  const needsSignIn =
    antigravity &&
    account !== 'managed' &&
    !savedAccountSelected &&
    (account === 'system' || isAntigravityGoogleMethod(method))
  const hasFailure = failure != null || failureRows > 0
  const follow = needsSignIn || (antigravity && hasFailure)
  const view = useAntigravityChatSignIn(follow ? target : null)
  const authVersion = useSyncExternalStore(
    follow ? subscribeAntigravityChatSignIns : subscribeToNothing,
    () => (follow ? readAntigravityChatAuthVersion(target) : 0),
    () => 0
  )
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const hostKey = environmentId ?? ''
  const [baseline, setBaseline] = useNativeChatViewState<{
    hostKey: string
    failure: unknown
    rows: number
    authVersion: number
  } | null>('antigravity-sign-in-baseline', null)
  useEffect(() => {
    if (!antigravity || !hasFailure) {
      if (baseline !== null) {
        setBaseline(null)
      }
      return
    }
    if (
      baseline === null ||
      baseline.hostKey !== hostKey ||
      baseline.failure !== failure ||
      baseline.rows !== failureRows
    ) {
      setBaseline({ hostKey, failure, rows: failureRows, authVersion })
    }
  }, [antigravity, hasFailure, baseline, setBaseline, hostKey, failure, failureRows, authVersion])
  const signedInSinceFailure =
    antigravity &&
    hasFailure &&
    baseline !== null &&
    baseline.hostKey === hostKey &&
    baseline.failure === failure &&
    baseline.rows === failureRows &&
    authVersion !== baseline.authVersion &&
    hasVerifiedAntigravityCredentials(view.auth, detection)
  const shown = needsSignIn || signedInSinceFailure
  const signingIn = antigravityChatSignInRunning(view.flow)
  return useMemo(() => {
    if (!shown) {
      return null
    }
    const host: RuntimeClientTarget =
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }
    return {
      signingIn,
      signedIn: signedInSinceFailure,
      signIn: () => void startAntigravityChatSignIn(host, 'signIn')
    }
  }, [shown, environmentId, signingIn, signedInSinceFailure])
}
