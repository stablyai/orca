'use client'

// Registers this browser for Web Push, then hands the subscription to a paired desktop host
// through the exact same sealed-offer tunnel mechanism /sessions uses (see web-session-offer-wait.ts
// and web-session-seal.ts) — no new transport. See the long comment above `registerOnHost` for how
// the final hop (actually calling the host's `notifications.registerWebPush` RPC method) works and
// what it assumes about the web client served at the tunnel URL.

import { useCallback, useEffect, useRef, useState } from 'react'
import { createBrowserKey } from '../sessions/web-session-seal'
import { api, errorText, waitForOffer } from '../sessions/web-session-offer-wait'

type Host = {
  machineId: string
  label: string
  platform: string
  topoVersion: string
  webClient: boolean
  online: boolean
  lastSeenAt: number
}

type Support = 'checking' | 'unsupported' | 'needs-install' | 'ready'

type Progress =
  | { kind: 'idle' }
  | { kind: 'working'; label: string }
  | { kind: 'subscribed'; host: string }
  | { kind: 'error'; message: string }

const BRIDGE_TIMEOUT_MS = 20_000

function isStandalone(): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  const nav = navigator as Navigator & { standalone?: boolean }
  return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true
}

/** VAPID keys arrive base64url-encoded; pushManager.subscribe wants raw bytes. */
function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64Url.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

async function subscribeToPush(vapidPublicKey: string): Promise<{
  endpoint: string
  keys: { p256dh: string; auth: string }
}> {
  const registration = await navigator.serviceWorker.register('/push-sw.js')
  await navigator.serviceWorker.ready
  const existing = await registration.pushManager.getSubscription()
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey)
    }))
  const json = subscription.toJSON()
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    throw new Error('push_subscription_incomplete')
  }
  return { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } }
}

/**
 * Opens a blank popup synchronously (call this directly from the click handler, before any
 * `await`, or Safari/Chrome popup blockers will swallow it once we later know the real URL).
 */
function openBridgePopup(): Window | null {
  return window.open('about:blank', 'topo-webpush-bridge', 'width=420,height=360')
}

/**
 * Hands the subscription to `host` so it can call its own `notifications.registerWebPush` RPC
 * method, reusing the /sessions sealed-offer flow to reach it:
 *
 *   1. Same as web-sessions-panel.tsx's `start()`: mint a browser key, POST /web/sessions to ask
 *      that host to open a tunnel, long-poll /web/sessions/commands/[commandId] for the sealed
 *      offer, and decrypt it into a `webClientUrl` — the live tunnel straight to that host's local
 *      runtime (same code, imported, not copied).
 *   2. Unlike /sessions, this tab itself must NOT navigate there — the whole point is to keep it on
 *      topo-cloud's own origin, since the push subscription and its service worker only make sense
 *      on this origin. So the bundled web client (the same renderer /sessions navigates to) opens in
 *      the `popup` passed in (pre-opened synchronously by the caller, to survive popup blockers),
 *      with the subscription appended to the URL's existing hash as `&webpush=<json>` — appended,
 *      never replacing it, since that hash already carries the pairing offer (and possibly
 *      `mirror=`) the web client needs to parse first; see `withDefaultMirror` in
 *      `web-session-offer-wait.ts` for the same append convention.
 *   3. That renderer bundle is the thing that actually opens the authenticated E2EE RPC connection
 *      (`src/renderer/src/web/pairing/WebPushBridge.tsx`, entered instead of the normal app whenever
 *      main.tsx sees a `webpush=` hash param). Once it calls `notifications.registerWebPush`, it
 *      replies with `window.opener.postMessage({ type: 'topo-webpush-registered', ok, error? }, '*')`.
 */
function registerOnHost(
  popup: Window,
  webClientUrl: string,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } }
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const bridgeUrl = `${webClientUrl}&webpush=${encodeURIComponent(JSON.stringify(subscription))}`
    const bridgeOrigin = new URL(webClientUrl).origin

    const cleanup = () => {
      window.removeEventListener('message', onMessage)
      clearTimeout(timer)
    }
    const onMessage = (event: MessageEvent) => {
      if (settled || event.source !== popup || event.origin !== bridgeOrigin) {
        return
      }
      const data = event.data as { type?: string; ok?: boolean; error?: string } | null
      if (!data || data.type !== 'topo-webpush-registered') {
        return
      }
      settled = true
      cleanup()
      if (data.ok) {
        resolve()
      } else {
        reject(new Error(data.error ?? 'host_registration_failed'))
      }
    }
    const timer = setTimeout(() => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      reject(new Error('timeout'))
    }, BRIDGE_TIMEOUT_MS)

    window.addEventListener('message', onMessage)
    popup.location.href = bridgeUrl
  })
}

export function PushSubscribePanel({ vapidPublicKey }: { vapidPublicKey: string }) {
  const [support, setSupport] = useState<Support>('checking')
  const [hosts, setHosts] = useState<Host[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [progress, setProgress] = useState<Progress>({ kind: 'idle' })
  const unmounted = useRef(false)

  useEffect(() => {
    unmounted.current = false
    return () => {
      unmounted.current = true
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') {
      return
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      setSupport('unsupported')
      return
    }
    if (!isStandalone()) {
      setSupport('needs-install')
      return
    }
    setSupport('ready')
  }, [])

  const loadHosts = useCallback(async () => {
    try {
      const data = await api<{ hosts: Host[] }>('/web/sessions')
      setHosts(data.hosts)
      setLoadError(null)
    } catch (error) {
      setLoadError(errorText(error instanceof Error ? error.message : 'failed'))
    }
  }, [])

  useEffect(() => {
    if (support === 'ready') {
      void loadHosts()
    }
  }, [support, loadHosts])

  const subscribe = async (host: Host) => {
    // Opened synchronously, before any `await`, so Safari/Chrome don't treat the later navigation
    // as an unsolicited popup — see openBridgePopup's comment.
    const popup = openBridgePopup()
    if (!popup) {
      setProgress({
        kind: 'error',
        message: 'Habilita ventanas emergentes para este sitio e inténtalo de nuevo.'
      })
      return
    }
    setProgress({ kind: 'working', label: 'Activando notificaciones…' })
    try {
      const subscription = await subscribeToPush(vapidPublicKey)
      setProgress({ kind: 'working', label: `Conectando con ${host.label}…` })
      const key = await createBrowserKey()
      const { commandId } = await api<{ commandId: string; sessionId: string }>('/web/sessions', {
        method: 'POST',
        body: JSON.stringify({
          machineId: host.machineId,
          ttlMinutes: 30,
          browserPublicKey: key.publicKey
        })
      })
      const opened = await waitForOffer(
        commandId,
        key.privateKey,
        () => api(`/web/sessions/commands/${encodeURIComponent(commandId)}`),
        () => unmounted.current
      )
      setProgress({ kind: 'working', label: `Vinculando con ${host.label}…` })
      await registerOnHost(popup, opened, subscription)
      popup.close()
      if (!unmounted.current) {
        setProgress({ kind: 'subscribed', host: host.label })
      }
    } catch (error) {
      popup.close()
      if (!unmounted.current) {
        setProgress({
          kind: 'error',
          message: errorText(error instanceof Error ? error.message : 'failed')
        })
      }
    }
  }

  if (support === 'checking') {
    return <p className="muted">Cargando…</p>
  }

  if (support === 'unsupported') {
    return (
      <div className="alert error" role="alert">
        Este navegador no soporta notificaciones push.
      </div>
    )
  }

  if (support === 'needs-install') {
    return (
      <div className="alert notice" role="status">
        Antes de activar notificaciones, agrega esta página a tu pantalla de inicio (Compartir →
        Agregar a inicio) y ábrela desde ahí.
      </div>
    )
  }

  const busy = progress.kind === 'working'

  return (
    <div className="sessions">
      {loadError ? (
        <div className="alert error" role="alert">
          {loadError}
        </div>
      ) : null}
      {progress.kind === 'working' ? (
        <div className="alert notice" role="status">
          {progress.label}
        </div>
      ) : null}
      {progress.kind === 'subscribed' ? (
        <div className="alert notice" role="status">
          Notificaciones activadas a través de {progress.host}.
        </div>
      ) : null}
      {progress.kind === 'error' ? (
        <div className="alert error" role="alert">
          {progress.message}
        </div>
      ) : null}

      <h2>Hosts</h2>
      {hosts === null ? (
        <p className="muted">Cargando…</p>
      ) : hosts.length === 0 ? (
        <p className="muted">
          Aún no hay hosts. En el equipo que quieres usar, abre Topo, inicia sesión en Topo Cloud y
          activa Settings → Remote Topo Servers → «Sesiones web desde Topo Cloud».
        </p>
      ) : (
        <ul className="rows">
          {hosts.map((host) => (
            <li key={host.machineId} className="row">
              <div className="row-main">
                <div className="row-title">
                  <span className={host.online ? 'dot online' : 'dot'} aria-hidden />
                  {host.label}
                </div>
                <div className="row-meta muted">
                  {host.platform} · Topo {host.topoVersion} · {host.online ? 'En línea' : 'Desconectado'}
                </div>
              </div>
              {host.online && host.webClient ? (
                <div className="row-actions">
                  <button type="button" disabled={busy} onClick={() => void subscribe(host)}>
                    Vincular notificaciones
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
