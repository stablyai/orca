import { BrowserError } from '../../browser-error'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { isConfirmedAgentRpcCaller } from '../../../runtime/rpc/callers/rpc-caller-identity'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
import type {
  BrowserGotoResult,
  BrowserBackResult,
  BrowserReloadResult,
  BrowserStopResult
} from '#shared/browser/runtime/runtime-browser-contracts'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '#shared/browser/navigation/browser-url'
import { ORCA_TAB_SESSION_PREFIX } from '../session-lifecycle/agent-browser-session-name'
import {
  EMBEDDED_NAVIGATION_TIMEOUT_MS,
  failedLoadBecameDownload,
  isAbortedNavigationError,
  isWaitingForMainFrameResponse,
  isWebContentsLoading,
  waitForInFlightNavigation
} from './agent-browser-navigation-settle'
import { whenBrowserExtensionsReadyForPage } from '../../extensions/profile-sessions/browser-extension-page-start'
import {
  currentBrowserDocument,
  untilLoadedOrUsable
} from '../../guest-lifecycle/browser-guest-document'
import { claimBrowserPageFirstLoad } from '../../guest-lifecycle/browser-page-memory'
import { isPlainRecord } from '#shared/validation/plain-record'
import { navigateWebContentsHistory } from './agent-browser-history-navigation'
import { browserGuestHasNothingToReload } from '#shared/browser/guest-lifecycle/browser-guest-reloadability'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import { requireUnqueuedWebContents } from './agent-browser-unqueued-target'
import { errorMessage } from '#shared/errors/error-message'

export class AgentBrowserNavigationCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      | 'assertCommandAdmission'
      | 'browserManager'
      | 'createPageUnavailableError'
      | 'enqueueInertAction'
      | 'getWebContents'
      | 'requireTargetWebContents'
      | 'resolveCommandTarget'
    >
  ) {}

  async goto(
    url: string,
    worktreeId?: string,
    browserPageId?: string,
    { awaitFirstLoad, ...options }: { reportEffects?: boolean; awaitFirstLoad?: boolean } = {}
  ): Promise<BrowserGotoResult> {
    // A person's window also opens links this way, whose address a page chose. Read before queueing.
    const isAgentCommand = isConfirmedAgentRpcCaller(getActiveRpcCaller())
    return this.executor.enqueueInertAction(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        const wc = this.executor.requireTargetWebContents(target)
        const navigationUrl = normalizeBrowserNavigationUrl(url)
        if (!navigationUrl) {
          throw new BrowserError('invalid_argument', `Unsupported browser URL: ${url}`)
        }
        if (isAgentCommand) {
          this.executor.browserManager.noteCommandedNavigation(wc, navigationUrl)
        }
        // A tab opened at this URL is already loading it; loading again would resend the request.
        const firstLoad = awaitFirstLoad
          ? claimBrowserPageFirstLoad(target.browserPageId, navigationUrl)
          : null
        if (firstLoad && firstLoad.guest === wc) {
          const deadline = Date.now() + EMBEDDED_NAVIGATION_TIMEOUT_MS
          await untilLoadedOrUsable(wc, firstLoad.load)
          // Its address committed long ago, so a navigation the page started since still counts.
          return this.settleNavigation(worktreeId, target, wc, navigationUrl, false, deadline, {
            afterCommit: true
          })
        }
        // A new tab's profile may still be starting its extensions; its first page waits for them.
        await whenBrowserExtensionsReadyForPage(wc)
        if (wc.isDestroyed()) {
          throw new BrowserError('browser_tab_closed', 'Tab was closed while command was running')
        }
        const navigationState: { preventUnloadEvent: Electron.Event | null } = {
          preventUnloadEvent: null
        }
        const onWillPreventUnload = (event: Electron.Event): void => {
          navigationState.preventUnloadEvent = event
        }
        wc.on('will-prevent-unload', onWillPreventUnload)
        let navigationAborted = false
        const navigationDeadline = Date.now() + EMBEDDED_NAVIGATION_TIMEOUT_MS
        let navigationTimeout: ReturnType<typeof setTimeout> | null = null
        const outgoingDocument = currentBrowserDocument(wc)
        try {
          const load = Promise.race([
            wc.loadURL(navigationUrl),
            new Promise<never>((_resolve, reject) => {
              navigationTimeout = setTimeout(
                () =>
                  reject(
                    new Error(
                      `Browser navigation timed out after ${EMBEDDED_NAVIGATION_TIMEOUT_MS}ms`
                    )
                  ),
                EMBEDDED_NAVIGATION_TIMEOUT_MS
              )
              navigationTimeout.unref?.()
            })
          ])
          await untilLoadedOrUsable(wc, load, outgoingDocument)
        } catch (error) {
          if (navigationTimeout) {
            clearTimeout(navigationTimeout)
            navigationTimeout = null
          }
          if (!this.executor.getWebContents(target.webContentsId)) {
            throw this.executor.createPageUnavailableError(
              `${ORCA_TAB_SESSION_PREFIX}${target.browserPageId}`
            )
          }
          // ERR_ABORTED can also mean the page vetoed unloading.
          const accepted = isAbortedNavigationError(error)
            ? navigationState.preventUnloadEvent === null ||
              navigationState.preventUnloadEvent.defaultPrevented
            : await failedLoadBecameDownload(wc, navigationUrl, error)
          if (!accepted) {
            const failedUrl = isPlainRecord(error) && typeof error.url === 'string' ? error.url : ''
            const privateFailure = [navigationUrl, failedUrl].some(
              (url) => redactKagiSessionToken(url) !== url
            )
            throw new BrowserError(
              'browser_error',
              `Failed to navigate browser page ${target.browserPageId}: ${privateFailure ? 'Private navigation failed.' : errorMessage(error)}`
            )
          }
          navigationAborted = isAbortedNavigationError(error)
        } finally {
          wc.removeListener('will-prevent-unload', onWillPreventUnload)
          if (navigationTimeout) {
            clearTimeout(navigationTimeout)
          }
        }
        return this.settleNavigation(
          worktreeId,
          target,
          wc,
          navigationUrl,
          navigationAborted,
          navigationDeadline,
          { outgoingDocument }
        )
      },
      { ensureSession: false, ...options }
    )
  }

  private async settleNavigation(
    worktreeId: string | undefined,
    target: ResolvedBrowserCommandTarget,
    wc: Electron.WebContents,
    navigationUrl: string,
    navigationAborted: boolean,
    navigationDeadline: number,
    {
      afterCommit = false,
      outgoingDocument
    }: { afterCommit?: boolean; outgoingDocument?: ReturnType<typeof currentBrowserDocument> }
  ): Promise<BrowserGotoResult> {
    // A superseding navigation can still be loading when the first load rejects. The outgoing
    // page (its own load ending, a beforeunload replaceState) can also settle loadURL while
    // the requested navigation is pending, so getURL() still names the outgoing document.
    const committedUrl = wc.getURL()
    const pendingUrl = this.executor.browserManager.getInFlightNavigationUrl(wc)
    const settledBeforeCommit =
      !navigationAborted &&
      (afterCommit || committedUrl !== navigationUrl) &&
      (isWaitingForMainFrameResponse(wc) || (pendingUrl !== null && pendingUrl !== committedUrl))
    const navigationInFlight = navigationAborted || settledBeforeCommit
    if (navigationInFlight) {
      const outcome = await untilLoadedOrUsable(
        wc,
        waitForInFlightNavigation(wc, Math.max(0, navigationDeadline - Date.now())),
        outgoingDocument
      )
      // Only an aborted load fails at the deadline; an early-settled one reports the current page.
      if (navigationAborted && outcome === 'timed-out') {
        throw new BrowserError(
          'browser_error',
          `Failed to navigate browser page ${target.browserPageId}: Browser navigation timed out after ${EMBEDDED_NAVIGATION_TIMEOUT_MS}ms`
        )
      }
    }

    // Process swaps can replace the guest while retaining the page ID.
    const navigatedTarget = this.executor.resolveCommandTarget(worktreeId, target.browserPageId)
    const navigatedWebContents = this.executor.requireTargetWebContents(navigatedTarget)
    const loadError = navigationInFlight
      ? this.executor.browserManager.getBrowserPageLoadError(target.browserPageId)
      : null
    if (loadError) {
      throw new BrowserError(
        'browser_error',
        `Failed to navigate browser page ${target.browserPageId}: ${loadError.description} (${loadError.code})`
      )
    }
    return redactBrowserMetadata({
      url: navigatedWebContents.getURL(),
      title: navigatedWebContents.getTitle()
    })
  }

  async back(worktreeId?: string, browserPageId?: string): Promise<BrowserBackResult> {
    return this.executor.enqueueInertAction(
      worktreeId,
      browserPageId,
      (_sessionName, target) =>
        navigateWebContentsHistory(this.executor.getWebContents(target.webContentsId), 'back'),
      { ensureSession: false }
    )
  }

  async forward(worktreeId?: string, browserPageId?: string): Promise<BrowserBackResult> {
    return this.executor.enqueueInertAction(
      worktreeId,
      browserPageId,
      (_sessionName, target) =>
        navigateWebContentsHistory(this.executor.getWebContents(target.webContentsId), 'forward'),
      { ensureSession: false }
    )
  }

  // Not queued: the load it stops may be the queued command ahead of it, such as a reload.
  stop(worktreeId?: string, browserPageId?: string): BrowserStopResult {
    const wc = requireUnqueuedWebContents(this.executor, worktreeId, browserPageId)
    wc.stop()
    return redactBrowserMetadata({ url: wc.getURL(), title: wc.getTitle() })
  }

  async reload(
    worktreeId?: string,
    browserPageId?: string,
    { ignoreCache = false }: { ignoreCache?: boolean } = {}
  ): Promise<BrowserReloadResult> {
    // Reload directly because a process swap can destroy the helper session mid-command.
    return this.executor.enqueueInertAction(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        const wc = this.executor.getWebContents(target.webContentsId)
        if (!wc) {
          throw new BrowserError('browser_no_tab', 'Tab is no longer available')
        }
        if (browserGuestHasNothingToReload({ url: wc.getURL(), loading: wc.isLoading() })) {
          throw new BrowserError(
            'browser_error',
            'Nothing to reload: this page never finished loading. Navigate to its URL instead.'
          )
        }
        let timedOutBeforeCommit = false
        await new Promise<void>((resolve, reject) => {
          let settled = false
          let mainFrameCommitted = false
          let fallbackTimer: ReturnType<typeof setTimeout> | null = null

          const cleanup = (): void => {
            wc.removeListener('did-navigate', onDidNavigate)
            wc.removeListener('did-finish-load', onFinish)
            wc.removeListener('did-stop-loading', onStopLoading)
            wc.removeListener('did-fail-load', onFail)
            wc.removeListener('destroyed', finish)
            if (fallbackTimer) {
              clearTimeout(fallbackTimer)
              fallbackTimer = null
            }
          }
          const finish = (): void => {
            if (settled) {
              return
            }
            settled = true
            cleanup()
            resolve()
          }
          const onDidNavigate = (): void => {
            mainFrameCommitted = true
          }
          // Outgoing document's did-finish-load must not settle before the reload commits.
          const onFinish = (): void => {
            if (mainFrameCommitted) {
              finish()
            }
          }
          const onStopLoading = (): void => {
            if (!isWebContentsLoading(wc)) {
              finish()
            }
          }
          // Ignore ERR_ABORTED (-3) from an earlier load cancelled by reload(), and ignore subframe failures.
          const onFail = (
            _event: Electron.Event,
            errorCode: number,
            _errorDescription: string,
            _validatedUrl: string,
            isMainFrame: boolean
          ): void => {
            if (isMainFrame && errorCode !== -3) {
              finish()
            }
          }

          wc.on('did-navigate', onDidNavigate)
          wc.on('did-finish-load', onFinish)
          wc.on('did-stop-loading', onStopLoading)
          wc.on('did-fail-load', onFail)
          wc.once('destroyed', finish)
          // Clear this timer on load to release WebContents and listeners promptly.
          fallbackTimer = setTimeout(() => {
            timedOutBeforeCommit = !mainFrameCommitted
            finish()
          }, 10_000)
          if (typeof fallbackTimer.unref === 'function') {
            fallbackTimer.unref()
          }
          try {
            if (ignoreCache) {
              wc.reloadIgnoringCache()
            } else {
              wc.reload()
            }
          } catch (error) {
            settled = true
            cleanup()
            reject(error)
          }
        })
        if (wc.isDestroyed()) {
          throw new BrowserError('browser_no_tab', 'Tab is no longer available')
        }
        // did-fail-load also ends the wait; the page then shows an error document, not a reload.
        const loadError = this.executor.browserManager.getBrowserPageLoadError(target.browserPageId)
        if (loadError) {
          throw new BrowserError(
            'browser_error',
            `Reload failed: ${loadError.description} (${loadError.code})`
          )
        }
        if (timedOutBeforeCommit) {
          throw new BrowserError('browser_error', 'Reload timed out before the page responded')
        }
        return redactBrowserMetadata({ url: wc.getURL(), title: wc.getTitle() })
      }
    )
  }
}
