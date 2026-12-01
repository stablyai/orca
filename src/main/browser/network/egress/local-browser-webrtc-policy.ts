import { app, type Session, type WebContents } from 'electron'
import type { ProxySession } from '../../../network/electron-default-proxy-session'
import { PROXY_PROBE_URL } from '../../../network/proxy-policy-resolution'
import { isProxySessionDirect } from '../../../network/proxy-settings'
import { onProxySessionReadinessChanged } from '../../../network/proxy-session-readiness-listeners'
import { localSshBrowserPartitionForSession } from '../../routing/local-host-partitions/local-ssh-browser-partitions'
import { browserRouteSessionRegistry } from '../../routing/sessions/browser-route-session-runtime'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'

type LocalBrowserWebRtcPolicy = 'default' | 'disable_non_proxied_udp'

const trackedGuestsBySession = new Map<
  ProxySession,
  { session: Session; guests: Set<WebContents> }
>()
const trackedGuests = new WeakSet<WebContents>()
const sessionGenerations = new WeakMap<ProxySession, number>()
const systemProxyDetectedBySession = new WeakSet<ProxySession>()
const pendingSystemProxyProbes = new WeakSet<ProxySession>()

let nonWebviewGuardInstalled = false

function isLocalBrowserProfileSession(candidate: Session): boolean {
  return (
    browserRouteSessionRegistry.getPartitionForSession(candidate) === null &&
    localSshBrowserPartitionForSession(candidate) === null &&
    browserSessionRegistry.profileIdForSession(candidate) !== null
  )
}

function isDirectLocalProfileSession(candidate: Session): boolean {
  return (
    isLocalBrowserProfileSession(candidate) &&
    isProxySessionDirect(candidate) &&
    !systemProxyDetectedBySession.has(candidate)
  )
}

function applyLocalBrowserWebRtcPolicy(guest: WebContents, policy: LocalBrowserWebRtcPolicy): void {
  if (guest.isDestroyed()) {
    return
  }
  try {
    guest.setWebRTCIPHandlingPolicy(policy)
  } catch {
    if (policy === 'disable_non_proxied_udp' && !guest.isDestroyed()) {
      try {
        guest.close()
      } catch {}
    }
  }
}

function syncTrackedGuestsForSession(
  proxySession: ProxySession,
  policyOverride?: LocalBrowserWebRtcPolicy
): void {
  const entry = trackedGuestsBySession.get(proxySession)
  if (!entry) {
    return
  }
  const policy =
    policyOverride ??
    (isDirectLocalProfileSession(entry.session) ? 'default' : 'disable_non_proxied_udp')
  for (const guest of entry.guests) {
    if (guest.isDestroyed()) {
      entry.guests.delete(guest)
      continue
    }
    applyLocalBrowserWebRtcPolicy(guest, policy)
  }
  if (entry.guests.size === 0) {
    trackedGuestsBySession.delete(proxySession)
  }
}

function reverifySystemProxyForDirectSession(sess: Session, generation: number): void {
  if (typeof sess.resolveProxy !== 'function' || pendingSystemProxyProbes.has(sess)) {
    return
  }
  pendingSystemProxyProbes.add(sess)
  void sess
    .resolveProxy(PROXY_PROBE_URL)
    .then(
      (resolved) => {
        if ((sessionGenerations.get(sess) ?? 0) !== generation) {
          return
        }
        if (resolved !== 'DIRECT') {
          systemProxyDetectedBySession.add(sess)
          syncTrackedGuestsForSession(sess, 'disable_non_proxied_udp')
        } else if (systemProxyDetectedBySession.delete(sess)) {
          syncTrackedGuestsForSession(sess)
        }
      },
      () => {
        if ((sessionGenerations.get(sess) ?? 0) === generation) {
          systemProxyDetectedBySession.add(sess)
          syncTrackedGuestsForSession(sess, 'disable_non_proxied_udp')
        }
      }
    )
    .finally(() => {
      pendingSystemProxyProbes.delete(sess)
    })
}

onProxySessionReadinessChanged((proxySession) => {
  systemProxyDetectedBySession.delete(proxySession)
  sessionGenerations.set(proxySession, (sessionGenerations.get(proxySession) ?? 0) + 1)
  syncTrackedGuestsForSession(proxySession)
})

/**
 * Tracks a local browser-profile browsing guest and keeps its WebRTC IP handling policy aligned
 * with the session's proxy state: `'default'` only when verified direct, `'disable_non_proxied_udp'`
 * while proxied, transitioning, failed, or unverified.
 */
export function syncLocalBrowserWebRtcPolicyForGuest(guest: WebContents): void {
  if (guest.isDestroyed() || !isLocalBrowserProfileSession(guest.session)) {
    return
  }
  const guestSession = guest.session
  if (!trackedGuests.has(guest)) {
    trackedGuests.add(guest)
    let entry = trackedGuestsBySession.get(guestSession)
    if (!entry) {
      entry = { session: guestSession, guests: new Set() }
      trackedGuestsBySession.set(guestSession, entry)
    }
    entry.guests.add(guest)
    guest.once('destroyed', () => {
      const current = trackedGuestsBySession.get(guestSession)
      if (!current) {
        return
      }
      current.guests.delete(guest)
      if (current.guests.size === 0) {
        trackedGuestsBySession.delete(guestSession)
      }
    })
  }
  if (isDirectLocalProfileSession(guestSession)) {
    applyLocalBrowserWebRtcPolicy(guest, 'default')
    reverifySystemProxyForDirectSession(guestSession, sessionGenerations.get(guestSession) ?? 0)
  } else {
    applyLocalBrowserWebRtcPolicy(guest, 'disable_non_proxied_udp')
    if (isProxySessionDirect(guestSession) && systemProxyDetectedBySession.has(guestSession)) {
      reverifySystemProxyForDirectSession(guestSession, sessionGenerations.get(guestSession) ?? 0)
    }
  }
}

/** Fence non-webview BrowserWindows (popups, offscreen pages) on proxied local profile sessions. */
export function ensureLocalBrowserWebRtcGuard(): void {
  if (nonWebviewGuardInstalled) {
    return
  }
  nonWebviewGuardInstalled = true
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') {
      syncLocalBrowserWebRtcPolicyForGuest(contents)
    }
  })
}
