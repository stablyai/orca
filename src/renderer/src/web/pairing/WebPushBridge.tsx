import { useEffect, useRef, useState } from 'react'
import {
  clearPairingInputFromAddressBar,
  decideWebPairingStartup,
  readPairingInputFromLocation
} from './web-pairing'
import {
  createStoredWebRuntimeEnvironment,
  readStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment
} from './web-runtime-environment'
import { callRuntimeEnvelope } from '../runtime/client/web-runtime-calls'
import { useTranslate } from '@/i18n/use-translate'

export type WebPushBridgeSubscription = {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

type BridgeStatus = 'connecting' | 'registering' | 'done' | 'error'

/**
 * `cloud/apps/topo-cloud`'s push-subscribe page opens this exact bundle (the same one `/sessions`
 * navigates to) in a popup, with `&webpush=<json>` appended to its already-sealed pairing URL hash
 * (never replacing it — the hash's `pairing=`/`mirror=` params must survive alongside it; see
 * `withDefaultMirror` in `cloud/apps/topo-cloud/app/sessions/web-session-offer-wait.ts` for the same
 * append convention). topo-cloud cannot hold the E2EE runtime connection itself — it is a separate
 * pnpm workspace from this app and cannot import `web-runtime-session.ts` — so this bridge opens the
 * connection on its behalf, makes the one RPC call, and reports back via `postMessage` to its opener.
 */
export function readWebPushBridgeSubscription(
  location: Pick<Location, 'hash'>
): WebPushBridgeSubscription | null {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''))
  const raw = params.get('webpush')
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as {
      endpoint?: unknown
      keys?: { p256dh?: unknown; auth?: unknown }
    }
    if (
      typeof parsed.endpoint !== 'string' ||
      typeof parsed.keys?.p256dh !== 'string' ||
      typeof parsed.keys?.auth !== 'string'
    ) {
      return null
    }
    return {
      endpoint: parsed.endpoint,
      keys: { p256dh: parsed.keys.p256dh, auth: parsed.keys.auth }
    }
  } catch {
    return null
  }
}

function postResultToOpener(ok: boolean, error?: string): void {
  window.opener?.postMessage(
    { type: 'topo-webpush-registered', ok, ...(error ? { error } : {}) },
    '*'
  )
}

// A plain top-level function (not a component or hook) so the compiler never has to lower its
// try/catch throws.
async function runWebPushRegistration(
  subscription: WebPushBridgeSubscription,
  isCancelled: () => boolean,
  setStatus: (status: BridgeStatus) => void,
  setError: (error: string) => void
): Promise<void> {
  try {
    // Same auto-pairing path main.tsx's WebRoot takes for an ordinary `/sessions` tunnel open —
    // duplicated rather than shared, so this bridge never touches WebRoot's app-loading state.
    const decision = decideWebPairingStartup({
      initialPairingInput: readPairingInputFromLocation(window.location),
      storedEnvironment: readStoredWebRuntimeEnvironment()
    })
    clearPairingInputFromAddressBar()
    const environment =
      decision.kind === 'auto-save-runtime-offer'
        ? createStoredWebRuntimeEnvironment({
            name: 'Topo Server',
            offer: decision.offer,
            previousEnvironment: readStoredWebRuntimeEnvironment()
          })
        : readStoredWebRuntimeEnvironment()
    if (!environment) {
      throw new Error('no_runtime_environment')
    }
    if (decision.kind === 'auto-save-runtime-offer') {
      saveStoredWebRuntimeEnvironment(environment)
    }
    if (isCancelled()) {
      return
    }
    setStatus('registering')
    const response = await callRuntimeEnvelope<{ registered?: unknown; reason?: unknown }>(
      'notifications.registerWebPush',
      { ...subscription, filter: {} },
      15_000
    )
    if (!response.ok) {
      throw new Error(response.error.message || response.error.code)
    }
    if (response.result.registered !== true) {
      throw new Error(
        typeof response.result.reason === 'string' ? response.result.reason : 'register_failed'
      )
    }
    if (isCancelled()) {
      return
    }
    setStatus('done')
    postResultToOpener(true)
  } catch (caught) {
    if (isCancelled()) {
      return
    }
    const message = caught instanceof Error ? caught.message : 'unknown_error'
    setError(message)
    setStatus('error')
    postResultToOpener(false, message)
  }
}

export function WebPushBridge({
  subscription
}: {
  subscription: WebPushBridgeSubscription
}): React.JSX.Element {
  const t = useTranslate()
  const [status, setStatus] = useState<BridgeStatus>('connecting')
  const [error, setError] = useState<string | null>(null)
  // Captured once per popup load: the ref's first value stands even if the prop identity changes later.
  const subscriptionRef = useRef(subscription)

  useEffect(() => {
    let cancelled = false
    void runWebPushRegistration(subscriptionRef.current, () => cancelled, setStatus, setError)
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100dvh',
        fontFamily: 'system-ui, sans-serif',
        padding: 24,
        textAlign: 'center'
      }}
    >
      {status === 'error' ? (
        <p>
          {t(
            'web.pairing.WebPushBridge.registerFailed',
            "Couldn't turn on notifications ({{value0}}). You can close this tab.",
            {
              value0: error
            }
          )}
        </p>
      ) : status === 'done' ? (
        <p>
          {t(
            'web.pairing.WebPushBridge.registered',
            'Notifications are on. You can close this tab.'
          )}
        </p>
      ) : (
        <p>{t('web.pairing.WebPushBridge.connecting', 'Connecting to your Topo…')}</p>
      )}
    </div>
  )
}
