import { ANTIGRAVITY_LIST_TIMEOUT_MS } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { useEffect, useRef, useState } from 'react'
import type { AntigravityAccountState } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { agyLoginRevisions } from '@/runtime/provider-accounts/sign-in/agy-login-revision-store'
import {
  isDocumentVisibilityProvenStale,
  registerStaleDocumentVisibilityRecovery
} from '@/lib/window-activity/stale-document-visibility'
import { useOnLaterChange } from './use-on-later-change'

// Saving the current login (as a sign-in does before it starts) changes the active account, and
// its token expiring changes its state, but neither changes the login, so they aren't in the key.
// A login with no name can't be told from the next one by name, so the host's count of changes to
// agy's stored login stands in for it.
function loginKey(state: AntigravityAccountState | null, revision: string | null): string | null {
  const current = state?.currentAccount
  if (!current || current.unread) {
    return null
  }
  if (current.subject !== null || current.email !== null) {
    return [current.subject, current.email].join('|')
  }
  // Unknown until the stream answers, so a stream reopening isn't a change.
  return revision === null ? null : `unnamed|${revision}`
}

/** Whether the window is shown, counting macOS's stale hidden state once input proves it shown. */
export function documentShown(): boolean {
  return (
    typeof document === 'undefined' ||
    document.visibilityState === 'visible' ||
    isDocumentVisibilityProvenStale()
  )
}

/** Whether the window is shown, calling `shown` each time it is shown again. macOS can leave the
 *  document reporting hidden after display sleep; input then proves it shown. */
function useWindowShown(active: boolean, shown: () => void): boolean {
  const [visible, setVisible] = useState(documentShown)
  const latestShown = useRef(shown)
  useEffect(() => {
    latestShown.current = shown
  })
  useEffect(() => {
    if (!active) {
      return
    }
    let before = documentShown()
    setVisible(before)
    const update = () => {
      const now = documentShown()
      if (now !== before) {
        before = now
        setVisible(now)
        if (now) {
          latestShown.current()
        }
      }
    }
    document.addEventListener('visibilitychange', update)
    const unregister = registerStaleDocumentVisibilityRecovery(update)
    return () => {
      document.removeEventListener('visibilitychange', update)
      unregister()
    }
  }, [active])
  return visible
}

function scheduleMissingFrameRead(fallback: MissingFrameRead) {
  const started = Date.now()
  return setTimeout(() => {
    const timeoutMs = ANTIGRAVITY_LIST_TIMEOUT_MS - (Date.now() - started)
    if (timeoutMs > 0) {
      fallback({ fresh: true, timeoutMs })
    }
  }, 3500)
}

/** The host's stream and count of changes to agy's stored login while `follow` and `visible`;
 *  null before the host answers. */
function useAgyLoginRevision(
  owner: RuntimeClientTarget,
  follow: boolean,
  visible: boolean,
  fallback?: MissingFrameRead
): string | null {
  const [login, setLogin] = useState<string | null>(null)
  const kind = owner.kind
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null
  useEffect(() => {
    if (!follow || !visible) {
      return
    }
    const target: RuntimeClientTarget =
      kind === 'environment' && environmentId
        ? { kind: 'environment', environmentId }
        : { kind: 'local' }
    const timer = fallback ? scheduleMissingFrameRead(fallback) : undefined
    const read = () => {
      const snapshot = agyLoginRevisions.read(target)
      if (snapshot.kind === 'known') {
        clearTimeout(timer)
      }
      setLogin(snapshot.kind === 'known' ? snapshot.state.login : null)
    }
    const unsubscribe = agyLoginRevisions.subscribe(read)
    const release = agyLoginRevisions.observe(target)
    read()
    return () => {
      clearTimeout(timer)
      if (fallback) {
        setLogin(null)
      }
      release()
      unsubscribe()
    }
  }, [follow, visible, kind, environmentId, fallback])
  return login
}

// setTimeout holds at most this long.
const LONGEST_TIMEOUT_MS = 2 ** 31 - 1

/** How long, from when the host answered, until the shown login turns Expired, where agy won't
 *  renew it (no refresh token, gcloud mode, or agy signed out). Time passing writes nothing for
 *  the host to see, and the host's clock decides, so it is counted from the answer. */
function expiresIn(state: AntigravityAccountState | null): number | null {
  const current = state?.currentAccount
  const left = current?.expiresIn
  if (left === undefined) {
    return null
  }
  return current?.cannotRefresh || state?.agyAdcAuth || state?.chatAgySignedOut ? left : null
}

type MissingFrameRead = (options: { fresh: true; timeoutMs: number }) => void

/** Re-reads the rows each time the host sees agy's stored login change (a terminal sign-in, a
 *  token refresh), and calls `loginChanged` once they show another login, so errors about the
 *  previous one clear. `follow`: the rows are the host's, whose login agy's stores hold. Returns
 *  whether the window is shown. */
export function useAgyLoginChange(
  owner: RuntimeClientTarget,
  follow: boolean,
  state: AntigravityAccountState | null,
  reread: () => void,
  loginChanged: () => void,
  watchExpiry = follow,
  fallback?: MissingFrameRead
): boolean {
  // Showing the window again opens a new stream, whose first answer reads once, since the host
  // stops watching while nothing follows; a host without the stream reads on showing instead.
  const streamed = useRef(false)
  const latestReread = useRef(reread)
  useEffect(() => {
    latestReread.current = reread
  })
  const visible = useWindowShown(watchExpiry, () => {
    if (follow && !streamed.current && !fallback) {
      reread()
    }
  })
  const login = useAgyLoginRevision(owner, follow, visible, fallback)
  // Every stream's first frame reads too: it comes once the host watches, so a change between the
  // rows' first read and the watch starting isn't missed.
  useEffect(() => {
    if (login !== null) {
      streamed.current = true
      latestReread.current()
    }
  }, [login])
  // An unread login is signed in even if we never learn its identity before sign-out.
  const presence = state ? (state.currentAccount ? 'signedIn' : 'signedOut') : null
  useOnLaterChange(presence, loginChanged)
  // The stream's count, without which stream it came on, so a reconnect isn't a change. WSL rows
  // never stream, so an unnamed login there keeps one key.
  const revision = follow ? (login?.split(':')[1] ?? null) : ''
  useOnLaterChange(loginKey(state, revision), loginChanged, presence === 'signedOut')
  const left = expiresIn(state)
  const shownLogin = state?.currentAccount ?? null
  // When the host answered: a window shown again counts down from then, not afresh.
  const answered = useRef<{ login: object | null; at: number }>({ login: null, at: 0 })
  // Each answer sets the timer again from the host's count, so a capped wait or a clock that differs
  // from the host's re-reads until it says Expired; a read that fails leaves the rows, and sets nothing.
  useEffect(() => {
    if (answered.current.login !== shownLogin) {
      answered.current = { login: shownLogin, at: Date.now() }
    }
    if (!watchExpiry || left === null || !visible || shownLogin === null) {
      return
    }
    const remaining = left - (Date.now() - answered.current.at)
    const timer = setTimeout(
      () => latestReread.current(),
      Math.min(Math.max(remaining, 0) + 1000, LONGEST_TIMEOUT_MS)
    )
    return () => clearTimeout(timer)
  }, [watchExpiry, left, visible, shownLogin])
  return visible
}
