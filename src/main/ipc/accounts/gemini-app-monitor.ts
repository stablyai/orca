import type { GeminiAppUsage } from '#shared/agent-usage/gemini-app-usage'
import { whenBrowserHubLoaded } from '../../browser/hub/browser-hub-loader'
import { DEFAULT_POLL_MS } from '../../rate-limits/service/service-types'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustRendererSender } from '../renderer-requests/main-renderer-sender-trust'
import {
  defaultUsageSession,
  fetchGeminiAppUsage
} from '../../rate-limits/providers/gemini-app/gemini-app-fetch'

export function registerGeminiAppMonitor(ipc: IpcHandleRegistrar, store: Store): void {
  const subscribers = new Map<Electron.WebContents, () => void>()
  let last: GeminiAppUsage = { status: 'loading' }
  let timer: NodeJS.Timeout | undefined
  let pending: Promise<void> | undefined
  let controller: AbortController | undefined
  let unsubscribe: (() => void) | undefined
  let profile: Electron.Session | null = null
  const enabled = () => {
    const ui = store.getUI()
    return (
      subscribers.size > 0 &&
      ui.statusBarVisible !== false &&
      ui.statusBarItems?.includes('gemini-app') === true
    )
  }
  function publish(value: GeminiAppUsage): void {
    last = value
    for (const sender of subscribers.keys()) {
      if (isFullTrustRendererSender(sender)) {
        sender.send('rateLimits:geminiAppUpdate', value)
      }
    }
  }
  function invalidate(): void {
    clearTimeout(timer)
    timer = undefined
    controller?.abort()
    controller = undefined
    pending = undefined
    profile?.cookies.off('changed', accountChanged)
    profile = null
    publish({ status: 'loading' })
  }
  const ACCOUNT_CHANGE_DEBOUNCE_MS = 1500
  function accountChanged(
    _event: Electron.Event,
    cookie: Electron.Cookie,
    cause: string,
    removed: boolean
  ): void {
    if (
      !/^(?:__Secure-[13]P)?(?:SID|HSID|SSID|SAPISID|APISID)$/.test(cookie.name) ||
      !/(^|\.)google\.com$/.test(cookie.domain ?? '')
    ) {
      return
    }
    // Chromium emits `overwrite` before replacing an existing cookie, and Google frequently refreshes
    // auth cookies during background usage-page loads; never abort an in-flight fetch for that.
    if (cause === 'overwrite' || (pending && !removed)) {
      return
    }
    if (removed) {
      invalidate()
      publish({ status: 'signIn' })
    } else {
      clearTimeout(timer)
      timer = undefined
    }
    if (enabled()) {
      timer = setTimeout(() => void refresh(), ACCOUNT_CHANGE_DEBOUNCE_MS)
    }
  }
  function schedule(): void {
    timer = setTimeout(() => void refresh(), DEFAULT_POLL_MS)
  }
  function refresh(): Promise<void> | undefined {
    if (!enabled()) {
      invalidate()
      return
    }
    const active = defaultUsageSession()
    if (active !== profile) {
      invalidate()
      profile = active
      profile?.cookies.on('changed', accountChanged)
    }
    if (pending) {
      return pending
    }
    clearTimeout(timer)
    timer = undefined
    const request = new AbortController()
    controller = request
    const read = active
      ? fetchGeminiAppUsage(active, request.signal)
      : Promise.resolve<GeminiAppUsage>({ status: 'notReady' })
    pending = read
      .catch((): GeminiAppUsage => ({ status: 'unavailable' }))
      .then((value) => {
        if (request.signal.aborted) {
          return
        }
        controller = undefined
        pending = undefined
        if (!enabled() || active !== defaultUsageSession()) {
          invalidate()
          reconcile()
          return
        }
        publish(value)
        schedule()
      })
    return pending
  }
  function reconcile(): void {
    if (!enabled()) {
      if (pending || timer || last.status !== 'loading') {
        invalidate()
      }
    } else if ((!timer && !pending) || profile !== defaultUsageSession()) {
      void refresh()
    }
  }
  ipc.handle('rateLimits:watchGeminiApp', (event) => {
    const sender = event.sender
    if (!isFullTrustRendererSender(sender) || event.senderFrame !== sender.mainFrame) {
      return
    }
    if (!subscribers.has(sender)) {
      const remove = () => {
        sender.off('destroyed', remove)
        sender.off('did-start-loading', remove)
        subscribers.delete(sender)
        if (!subscribers.size) {
          unsubscribe?.()
          unsubscribe = undefined
          invalidate()
        }
      }
      subscribers.set(sender, remove)
      sender.once('destroyed', remove)
      sender.once('did-start-loading', remove)
      if (!unsubscribe) {
        const stopWatchingUI = store.onUIChanged(reconcile)
        const stopWaitingForBrowser = whenBrowserHubLoaded(reconcile)
        unsubscribe = () => {
          stopWaitingForBrowser()
          stopWatchingUI()
        }
      }
    }
    reconcile()
    sender.send('rateLimits:geminiAppUpdate', last)
  })
  ipc.handle('rateLimits:unwatchGeminiApp', (event) => subscribers.get(event.sender)?.())
  ipc.handle('rateLimits:readGeminiAppUsage', (event) => {
    if (
      subscribers.has(event.sender) &&
      isFullTrustRendererSender(event.sender) &&
      event.senderFrame === event.sender.mainFrame
    ) {
      return refresh()
    }
    return undefined
  })
}
