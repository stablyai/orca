import { BrowserError } from '../../browser-error'
import { assertExpectedPageUrlForStep } from '../../cdp/input/browser-expected-page-url'
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { AgentBrowserBridgeShutdown } from '../session-lifecycle/agent-browser-bridge-shutdown'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import { assertRemoteCliPageAccess } from '../../routing/input-ownership/remote-cli-page-admission'
import type { ActionEffectsHost } from '../observation/agent-browser-action-effects'
import { isPageTextWithheld } from '../agent-browser-withheld-page-text'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import type { EnqueueTargetedCommandOptions } from './agent-browser-queued-command'
import { runPageRead } from './agent-browser-page-read-lane'

const EFFECTS_SNAPSHOT_TIMEOUT_MS = 5_000

export abstract class AgentBrowserBridgeActionEffects extends AgentBrowserBridgeShutdown {
  // Direct navigation and input can skip the helper. Restore inside the URL guard, before delivery.
  protected async deliverPageCommand<T>(
    sessionName: string,
    target: ResolvedBrowserCommandTarget,
    { pageAction, signal }: EnqueueTargetedCommandOptions,
    deliver: () => Promise<T>
  ): Promise<T> {
    const saved = this.pageInterceptPatterns.get(sessionName)
    if (pageAction && (saved || this.sessions.get(sessionName)?.unconfirmedRoutes?.size)) {
      const entry = this.processingQueues.get(sessionName)
      throwIfSignalAborted(signal)
      await waitForPromiseWithSignal(
        this.ensureSession(sessionName, target.browserPageId, target.webContentsId),
        signal
      )
      const session = this.requireLiveSession(sessionName)
      if (session.webContentsId !== target.webContentsId) {
        throw this.createPageUnavailableError(sessionName)
      }
      if (
        session.unconfirmedRoutes?.size ||
        session.activeInterceptPatterns.size < (saved?.size ?? 0)
      ) {
        throwIfSignalAborted(signal)
        await this.syncRoutes(sessionName, undefined, { signal })
        this.requireLiveSession(sessionName, session)
      }
      this.assertNotInterrupted(entry)
      assertRemoteCliBrowserAccess(target.webContentsId)
      assertExpectedPageUrlForStep()
    }
    return deliver()
  }

  protected actionEffectsHost(
    worktreeId: string | undefined,
    browserPageId: string,
    sessionName: string
  ): ActionEffectsHost {
    const currentTarget = (): ResolvedBrowserCommandTarget =>
      this.resolveCommandTarget(worktreeId, browserPageId)
    const workspaceTabs = (): Map<string, number> =>
      this.getRegisteredTabs(this.browserManager.getWorktreeIdForTab(browserPageId))
    const withholdsPageText = async (): Promise<boolean> => {
      try {
        const url = this.getWebContents(currentTarget().webContentsId)?.getURL() ?? ''
        return await isPageTextWithheld({ browserPageId, url })
      } catch {
        return false
      }
    }
    return {
      guest: () => {
        try {
          return this.getWebContents(currentTarget().webContentsId)
        } catch {
          return null
        }
      },
      tabUrls: () =>
        new Map(
          [...workspaceTabs()].map(([tabId, webContentsId]) => {
            const wc = this.getWebContents(webContentsId)
            try {
              assertRemoteCliPageAccess(webContentsId)
            } catch {
              return [tabId, null]
            }
            return [tabId, wc?.getURL() ?? null]
          })
        ),
      withholdsPageText,
      loadError: () => {
        const error = this.browserManager.getBrowserPageLoadError(browserPageId)
        return error ? `${error.description} (${error.code})` : null
      },
      httpStatus: () => this.browserManager.rowState.getBrowserPageHttpStatus(browserPageId),
      authNoticeProfile: () => this.resolveAuthNoticeProfile(browserPageId),
      hasDeltaBaseline: () => this.sessions.get(sessionName)?.hasDeltaBaseline === true,
      forgetDeltaBaseline: () => this.forgetDeltaBaseline(sessionName),
      snapshotDelta: () =>
        runPageRead(browserPageId, async () => {
          // Helper-free fast paths start the session here; a process swap reattaches it.
          await this.ensureSession(sessionName, browserPageId, currentTarget().webContentsId)
          // The reply names no page, so one withheld as the read starts must not return its text.
          const withheld = await withholdsPageText()
          const reply = await this.execAgentBrowser(sessionName, ['snapshot', '--delta'], {
            // A wedged page must not hold a finished action for agent-browser's 30 s.
            timeoutMs: EFFECTS_SNAPSHOT_TIMEOUT_MS,
            // This optional read can run before the action's URL check.
            interceptStep: 'snapshot',
            timeoutError: new BrowserError('browser_timeout', 'Timed out reading the page')
          })
          const session = this.sessions.get(sessionName)
          if (session) {
            session.hasDeltaBaseline = true
          }
          if (withheld) {
            throw new BrowserError('browser_error', 'This page withholds its text')
          }
          return reply
        }),
      observePageEvents: (listener) =>
        this.browserManager.observePageEvents(browserPageId, listener),
      admit: (webContentsId) => assertRemoteCliPageAccess(webContentsId)
    }
  }

  /** The daemon's delta baseline is no longer the page the agent last saw. */
  protected forgetDeltaBaseline(sessionName: string): void {
    const session = this.sessions.get(sessionName)
    if (session) {
      session.hasDeltaBaseline = false
    }
  }
}
