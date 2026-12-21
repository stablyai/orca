import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'
import { redactBrowserMetadata } from '../../../shared/browser/browser-metadata-redaction'
import { redactKagiSessionToken } from '../../../shared/browser/navigation/browser-url'
import { browserPageAttachFailureReason } from '../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { ORCA_BROWSER_GUEST_WEB_PREFERENCES } from '../../../shared/browser/guest-lifecycle/browser-guest-web-preferences'
import { BrowserError } from '../browser-error'
import type { BrowserSessionProfile } from '../../../shared/browser/workspaces/browser-workspace-types'
import { CookieClearInProgress } from '../sessions/profiles/browser-session-lazy-init-state'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import { installBrowserJavaScriptDialogs } from '../guest-lifecycle/prompts/browser-javascript-dialogs'
import { whenBrowserExtensionsStartFor } from '../extensions/profile-sessions/browser-extension-page-start'
import type { ServeBrowserPageState } from '../../runtime/browser/headless/serve-browser-tab-layout'
import { followPublicationLeasesWithFrameRate } from './offscreen-page-frame-rate'
import type { OffscreenFreedPage } from './offscreen-page-idle-freeing'
import { loadOffscreenPageUrl } from './offscreen-page-load'
import { ELECTRON_EMITTER_MAX_LISTENERS_PER_EVENT } from '../../window/electron-emitter-listener-budget'

// Match waitForTabRegistration. Offscreen pages have no interactive restore prompt.
const OFFSCREEN_REGISTRATION_TIMEOUT_MS = 11_000
const DEFAULT_VIEWPORT_WIDTH = 1280
const DEFAULT_VIEWPORT_HEIGHT = 800

type OffscreenCreateIdentity = {
  profile: BrowserSessionProfile
  worktreeId: string | undefined
  url: string
}

export type PendingOffscreenCreate = OffscreenCreateIdentity & {
  cancelled: boolean
  cancel: () => void
  promise: Promise<{ browserPageId: string }>
}

export function observeOffscreenPageNavigation(
  win: BrowserWindow,
  worktreeId: string,
  browserPageId: string,
  isCurrent: () => boolean,
  onPageNavigated: (page: ServeBrowserPageState) => void
): void {
  const report = (): void => {
    // A page replaced by a profile switch must not save its last address over the new one's.
    if (!isCurrent()) {
      return
    }
    onPageNavigated(
      redactBrowserMetadata({
        worktreeId,
        pageId: browserPageId,
        url: win.webContents.getURL(),
        title: win.webContents.getTitle()
      })
    )
  }
  // Persist at navigation milestones, avoiding writes for every dynamic title update.
  win.webContents.on('did-navigate-in-page', report)
  win.webContents.on('did-stop-loading', report)
}

export function resolveOffscreenCreateProfile(
  profileId?: string,
  expectedPartition?: string
): BrowserSessionProfile {
  // Reuse desktop profile partitions to preserve cookies and storage.
  const profile = profileId
    ? browserSessionRegistry.getProfile(profileId)
    : browserSessionRegistry.getDefaultNewTabProfile()
  // A deleted profile must not fall back to Default's cookie jar, as on desktop.
  if (!profile || (expectedPartition !== undefined && profile.partition !== expectedPartition)) {
    throw new BrowserError(
      'invalid_argument',
      `Browser profile ${profileId ?? 'default'} was not found`
    )
  }
  return profile
}

export function assertOffscreenProfileSwitchValid(args: {
  shutdownStarted: boolean
  browserPageId: string
  expectedWin: BrowserWindow
  currentWin: BrowserWindow | undefined
  profileId: string
  expectedPartition: string
}): void {
  if (args.shutdownStarted) {
    throw new Error('Offscreen browser backend is shutting down')
  }
  if (args.currentWin !== args.expectedWin || args.expectedWin.isDestroyed()) {
    throw new Error(`Browser page ${args.browserPageId} is not running`)
  }
  if (browserSessionRegistry.getProfile(args.profileId)?.partition !== args.expectedPartition) {
    throw new BrowserError('invalid_argument', `Browser profile ${args.profileId} was not found`)
  }
}

function assertOffscreenSessionReady(partition: string): void {
  const clearing = browserSessionRegistry.pendingCookieClear(partition)
  if (clearing) {
    throw new CookieClearInProgress(clearing)
  }
  if (browserSessionRegistry.needsSessionInitialization(partition)) {
    throw new Error('browser_session_proxy_failed')
  }
}

export async function prepareOffscreenProfile<T>(
  profile: BrowserSessionProfile,
  cancelled: PromiseWithResolvers<never>,
  finish: () => T
): Promise<T> {
  const deadline = setTimeout(() => {
    cancelled.reject(new Error('Tab registration timed out'))
  }, OFFSCREEN_REGISTRATION_TIMEOUT_MS)
  const wait = (work: Promise<unknown>): Promise<unknown> => Promise.race([work, cancelled.promise])
  try {
    while (true) {
      try {
        if (browserSessionRegistry.needsSessionInitialization(profile.partition)) {
          // Join the full cookie restore while retaining the proxy's normal deadline.
          await wait(
            browserSessionRegistry.ensureSessionInitialized(profile.partition, {
              readiness: 'navigation',
              waitForCookieRestore: true
            })
          )
          assertOffscreenSessionReady(profile.partition)
        }
        // A clear can interrupt an idle profile's reattach, so retry both steps after it.
        await wait(browserSessionRegistry.attachExtensions(profile.id))
        const starting = whenBrowserExtensionsStartFor(profile.id)
        if (starting) {
          await wait(starting)
        }
        assertOffscreenSessionReady(profile.partition)
        break
      } catch (error) {
        const reason = browserPageAttachFailureReason(error)
        if (reason === 'keychain_locked') {
          throw new BrowserError(
            'browser_session_cookie_restore_unread',
            'Cannot read saved cookies. Unlock the host’s keychain and try again.'
          )
        }
        if (reason === 'keychain_unavailable') {
          throw new BrowserError(
            'browser_session_cookie_restore_unread',
            process.platform === 'linux'
              ? 'Cannot read saved cookies. Set up and unlock GNOME Keyring or KWallet on the host, restart Quibo with the matching --password-store setting, then try again.'
              : 'Cannot read saved cookies. Unlock the host’s login keychain, restart orca serve from a signed-in desktop session, then try again.'
          )
        }
        if (!(error instanceof CookieClearInProgress)) {
          throw error
        }
        await wait(error.cleared)
      }
    }
  } finally {
    clearTimeout(deadline)
  }
  // Do not yield between the final clear check and creating or replacing the guest.
  return finish()
}

export function joinPendingOffscreenCreate(
  pendingCreates: Map<string, PendingOffscreenCreate>,
  browserPageId: string,
  identity: OffscreenCreateIdentity
): Promise<{ browserPageId: string }> | null {
  const pending = pendingCreates.get(browserPageId)
  if (!pending || pending.cancelled) {
    return null
  }
  if (
    pending.profile.partition === identity.profile.partition &&
    pending.worktreeId === identity.worktreeId &&
    pending.url === identity.url
  ) {
    return pending.promise
  }
  throw new Error(`Browser page ${browserPageId} already exists`)
}

/** Shares and allows cancelling an offscreen tab create waiting on deferred session initialization. */
export function schedulePendingOffscreenCreate(
  pendingCreates: Map<string, PendingOffscreenCreate>,
  browserPageId: string,
  identity: OffscreenCreateIdentity,
  finish: () => { browserPageId: string }
): Promise<{ browserPageId: string }> {
  const cancelledDeferred = Promise.withResolvers<never>()
  void cancelledDeferred.promise.catch(() => {})
  const entry: PendingOffscreenCreate = {
    ...identity,
    cancelled: false,
    cancel: () => {
      if (!entry.cancelled) {
        entry.cancelled = true
        cancelledDeferred.reject(
          new Error(`Browser page ${browserPageId} was closed before creation finished`)
        )
      }
    },
    promise: Promise.resolve({ browserPageId })
  }
  entry.promise = (async () => {
    try {
      return await prepareOffscreenProfile(identity.profile, cancelledDeferred, () => {
        if (entry.cancelled || pendingCreates.get(browserPageId) !== entry) {
          throw new Error(`Browser page ${browserPageId} was closed before creation finished`)
        }
        pendingCreates.delete(browserPageId)
        return finish()
      })
    } finally {
      if (pendingCreates.get(browserPageId) === entry) {
        pendingCreates.delete(browserPageId)
      }
    }
  })()
  pendingCreates.set(browserPageId, entry)
  return entry.promise
}

export async function cancelPendingOffscreenCreate(
  pendingCreates: Map<string, PendingOffscreenCreate>,
  browserPageId: string
): Promise<void> {
  const pending = pendingCreates.get(browserPageId)
  if (!pending) {
    return
  }
  pending.cancel()
  await pending.promise.catch(() => {})
}

export async function cancelAllPendingOffscreenCreates(
  pendingCreates: Map<string, PendingOffscreenCreate>
): Promise<void> {
  const entries = [...pendingCreates.values()]
  for (const entry of entries) {
    entry.cancel()
  }
  await Promise.allSettled(entries.map((entry) => entry.promise))
}

export function createOffscreenPageWindow(partition: string): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    width: DEFAULT_VIEWPORT_WIDTH,
    height: DEFAULT_VIEWPORT_HEIGHT,
    webPreferences: {
      ...ORCA_BROWSER_GUEST_WEB_PREFERENCES,
      partition,
      // Reports typed form input, so Memory Saver keeps these pages as it keeps desktop ones.
      preload: join(resolveMainBundleDir(__dirname), 'browser-offscreen-page-preload.js'),
      // A hidden window on a headless display has no surface to draw into, so captures came back blank.
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Sandboxed and without Node, this only runs the session's preloads in iframes too.
      nodeIntegrationInSubFrames: true
    }
  })
  // Nothing reads offscreen paint frames: CDP captures and screencasts copy from the compositor,
  // and delivering every animation frame to main costs hundreds of MB per animated tab.
  win.webContents.stopPainting()
  // Same browser subsystems watch it as a desktop guest, so the same per-event budget.
  win.webContents.setMaxListeners(ELECTRON_EMITTER_MAX_LISTENERS_PER_EVENT)
  followPublicationLeasesWithFrameRate(win.webContents)
  // Server pages have no window to ask in; agents and phones answer their dialogs.
  installBrowserJavaScriptDialogs(win.webContents, () => null)
  return win
}

// Detach before destroy: rejected CDP snapshots can call capturePage during teardown and crash Electron 43.7.8.
export function endDebuggerSessions(win: BrowserWindow): void {
  const dbg = win.webContents.debugger
  if (!dbg.isAttached()) {
    return
  }
  try {
    dbg.detach()
  } catch {
    // The page is being destroyed either way; a failed detach must not keep it alive.
  }
}

export function startOffscreenPageLoad(args: {
  win: BrowserWindow
  requestedUrl: string
  freed: OffscreenFreedPage | undefined
  httpReferrer?: Electron.Referrer
  requestedUrlByWindow: WeakMap<BrowserWindow, string>
}): void {
  const { win, requestedUrl, freed, httpReferrer, requestedUrlByWindow } = args
  const url = requestedUrl || 'about:blank'
  // A woken page comes back with its back/forward list; a failed or superseded restore still
  // left that history, so only an empty page needs the saved URL.
  const load = (): Promise<void> =>
    freed
      ? win.webContents.navigationHistory
          .restore({ entries: freed.entries, index: freed.index })
          .catch(() =>
            win.webContents.navigationHistory.length() > 0
              ? undefined
              : loadOffscreenPageUrl(win, url)
          )
      : loadOffscreenPageUrl(win, url, httpReferrer)
  void load()
    .catch((error) => {
      console.warn(
        '[offscreen-browser] page load failed:',
        error instanceof Error ? error.message : String(error)
      )
    })
    .finally(() => {
      // A profile switch only needs the submitted address until the first load settles.
      requestedUrlByWindow.set(win, redactKagiSessionToken(requestedUrl))
    })
}
