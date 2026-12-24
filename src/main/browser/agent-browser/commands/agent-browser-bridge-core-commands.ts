import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import type { BrowserSnapshotOptions } from '../../../../shared/rpc-contract/browser/browser-observation-params'
import type {
  BrowserSnapshotResult,
  BrowserClickResult,
  BrowserGotoResult,
  BrowserFillResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { assertClipboardTextWriteWithinLimitWithYield } from '../../../../shared/clipboard/clipboard-text'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../shared/browser/navigation/browser-url'
import { BrowserError } from '../../browser-error'
import { ORCA_TAB_SESSION_PREFIX } from '../session-lifecycle/agent-browser-session-name'
import { FILL_ELEMENT_FUNCTION } from '../../cdp/input/browser-element-functions'
import {
  EMBEDDED_NAVIGATION_TIMEOUT_MS,
  isAbortedNavigationError,
  isWaitingForMainFrameResponse,
  waitForInFlightNavigation
} from './agent-browser-navigation-settle'
import { AgentBrowserBridgeQueue } from '../command-queue/agent-browser-bridge-queue'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import { assertRemoteCliPageAccess } from '../../routing/input-ownership/remote-cli-page-admission'
import { agentBrowserSnapshotArgs } from '../protocol/agent-browser-snapshot-arguments'
import { runPageRead } from '../command-queue/agent-browser-page-read-lane'
import { enrichSnapshotWithDomInteractiveFallback } from '../observation/agent-browser-snapshot-dom-fallback'
import { withSnapshotAuthGuard } from '../observation/browser-auth-notice'
import { isPageTextWithheld } from '../agent-browser-withheld-page-text'
import { getBrowserPasskeyRequest } from '../../webauthn/browser-passkey-requests'
import { whenBrowserExtensionsReadyForPage } from '../../extensions/profile-sessions/browser-extension-page-start'
import { claimBrowserPageFirstLoad } from '../../guest-lifecycle/browser-page-memory'
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import { errorMessage } from '../../../../shared/errors/error-message'

export abstract class AgentBrowserBridgeCoreCommands extends AgentBrowserBridgeQueue {
  async snapshot(
    worktreeId?: string,
    browserPageId?: string,
    options: BrowserSnapshotOptions = {}
  ): Promise<BrowserSnapshotResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName, target) => {
      const wc = this.requireTargetWebContents(target)
      // Track cross-document loads (including same-URL reloads) from before agent-browser reads the AX tree through DOM enrichment.
      let docNavigated = false
      const onDocNavigate = (): void => {
        docNavigated = true
      }
      const beforeUrl = wc.getURL()
      wc.on('did-navigate', onDocNavigate)
      let liveTarget = target
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent-browser's snapshot --json answers the snapshot and refs of BrowserSnapshotResult; page fields are set below.
        const result = (await runPageRead(target.browserPageId, async () => {
          // A process swap while the read waited its turn replaces the guest and drops its session.
          liveTarget = this.resolveCommandTarget(worktreeId, target.browserPageId)
          await this.ensureSession(sessionName, liveTarget.browserPageId, liveTarget.webContentsId)
          return this.execAgentBrowser(sessionName, agentBrowserSnapshotArgs(options))
        })) as BrowserSnapshotResult
        // The agent now holds this tree, so its next action diffs against a fresh baseline.
        this.forgetDeltaBaseline(sessionName)
        // Re-check liveness and admission: the page may have closed or navigated to an unpermitted document while the snapshot ran.
        const liveWc = this.requireTargetWebContents(liveTarget)
        assertRemoteCliPageAccess(liveWc.id)
        const currentUrl = liveWc.getURL()
        const currentTitle = liveWc.getTitle()
        const { snapshot, domFallback, httpStatus, authNotice } = await withSnapshotAuthGuard({
          guest: liveWc,
          url: currentUrl,
          isCurrentGuest: () =>
            this.getRegisteredPageWebContentsId(liveTarget.browserPageId, worktreeId) === liveWc.id,
          getHttpStatus: () =>
            this.browserManager.getBrowserPageHttpStatus(liveTarget.browserPageId),
          profile: this.resolveAuthNoticeProfile(liveTarget.browserPageId),
          skipDomProbe:
            this.isSessionScopedToChildFrame(sessionName) ||
            (await isPageTextWithheld({
              browserPageId: liveTarget.browserPageId,
              url: currentUrl
            })),
          run: (isCurrentDoc) =>
            enrichSnapshotWithDomInteractiveFallback(liveWc, result.snapshot, options, {
              skip:
                this.isSessionScopedToChildFrame(sessionName) ||
                docNavigated ||
                liveWc !== wc ||
                currentUrl !== beforeUrl,
              isStale: () => docNavigated || !isCurrentDoc()
            })
        })
        return {
          ...result,
          snapshot,
          ...(domFallback ? { domFallback } : {}),
          browserPageId: target.browserPageId,
          url: redactKagiSessionToken(currentUrl),
          title: redactKagiSessionToken(currentTitle),
          ...(httpStatus !== undefined ? { httpStatus } : {}),
          ...(authNotice ? { authNotice } : {}),
          passkeyRequest: getBrowserPasskeyRequest(liveWc.id)
        }
      } finally {
        if (!wc.isDestroyed()) {
          wc.removeListener('did-navigate', onDocNavigate)
        }
      }
    })
  }

  async click(
    element: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserClickResult> {
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        return (await this.execAgentBrowser(sessionName, ['click', element])) as BrowserClickResult
      },
      { elements: [element] }
    )
  }

  async dblclick(
    element: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserClickResult> {
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent-browser's dblclick --json answers the BrowserClickResult shape.
        return (await this.execAgentBrowser(sessionName, [
          'dblclick',
          element
        ])) as BrowserClickResult
      },
      { elements: [element] }
    )
  }

  async goto(
    url: string,
    worktreeId?: string,
    browserPageId?: string,
    { awaitFirstLoad, ...options }: { reportEffects?: boolean; awaitFirstLoad?: boolean } = {}
  ): Promise<BrowserGotoResult> {
    return this.enqueueInertAction(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        const wc = this.requireTargetWebContents(target)
        const navigationUrl = normalizeBrowserNavigationUrl(url)
        if (!navigationUrl) {
          throw new BrowserError('invalid_argument', `Unsupported browser URL: ${url}`)
        }
        // A tab opened at this URL is already loading it; loading again would resend the request.
        const firstLoad = awaitFirstLoad
          ? claimBrowserPageFirstLoad(target.browserPageId, navigationUrl)
          : null
        if (firstLoad && firstLoad.guest === wc) {
          const deadline = Date.now() + EMBEDDED_NAVIGATION_TIMEOUT_MS
          await firstLoad.load
          // Its address committed long ago, so a navigation the page started since still counts.
          return this.settleNavigation(worktreeId, target, wc, navigationUrl, false, deadline, true)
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
        try {
          await Promise.race([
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
        } catch (error) {
          if (navigationTimeout) {
            clearTimeout(navigationTimeout)
            navigationTimeout = null
          }
          if (!this.getWebContents(target.webContentsId)) {
            throw this.createPageUnavailableError(
              `${ORCA_TAB_SESSION_PREFIX}${target.browserPageId}`
            )
          }
          // ERR_ABORTED can also mean the page vetoed unloading.
          if (
            !isAbortedNavigationError(error) ||
            (navigationState.preventUnloadEvent !== null &&
              !navigationState.preventUnloadEvent.defaultPrevented)
          ) {
            const failedUrl = isPlainRecord(error) && typeof error.url === 'string' ? error.url : ''
            const privateFailure = [navigationUrl, failedUrl].some(
              (url) => redactKagiSessionToken(url) !== url
            )
            throw new BrowserError(
              'browser_error',
              `Failed to navigate browser page ${target.browserPageId}: ${privateFailure ? 'Private navigation failed.' : errorMessage(error)}`
            )
          }
          navigationAborted = true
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
          navigationDeadline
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
    afterCommit = false
  ): Promise<BrowserGotoResult> {
    // A superseding navigation can still be loading when the first load rejects. The outgoing
    // page (its own load ending, a beforeunload replaceState) can also settle loadURL while
    // the requested navigation is pending, so getURL() still names the outgoing document.
    const committedUrl = wc.getURL()
    const pendingUrl = this.browserManager.getInFlightNavigationUrl(wc)
    const settledBeforeCommit =
      !navigationAborted &&
      (afterCommit || committedUrl !== navigationUrl) &&
      (isWaitingForMainFrameResponse(wc) || (pendingUrl !== null && pendingUrl !== committedUrl))
    const navigationInFlight = navigationAborted || settledBeforeCommit
    if (navigationInFlight) {
      const outcome = await waitForInFlightNavigation(
        wc,
        Math.max(0, navigationDeadline - Date.now())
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
    const navigatedTarget = this.resolveCommandTarget(worktreeId, target.browserPageId)
    const navigatedWebContents = this.requireTargetWebContents(navigatedTarget)
    const loadError = navigationInFlight
      ? this.browserManager.getBrowserPageLoadError(target.browserPageId)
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

  async fill(
    element: string,
    value: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserFillResult> {
    await assertClipboardTextWriteWithinLimitWithYield(value)
    // agent-browser's fill types into whatever holds focus and sends text per character; set the
    // resolved element's value in one call instead.
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        await this.actOnElement(sessionName, element, 'fill', FILL_ELEMENT_FUNCTION, {
          args: [value],
          movesFocus: true
        })
        return { filled: element }
      },
      { requireScopedTarget: true, elements: [element] }
    )
  }
}
