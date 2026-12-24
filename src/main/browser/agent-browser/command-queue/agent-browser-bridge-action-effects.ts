import { BrowserError } from '../../browser-error'
import { AgentBrowserBridgeShutdown } from '../session-lifecycle/agent-browser-bridge-shutdown'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import { assertRemoteCliPageAccess } from '../../routing/input-ownership/remote-cli-page-admission'
import type { ActionEffectsHost } from '../observation/agent-browser-action-effects'
import { isPageTextWithheld } from '../agent-browser-withheld-page-text'
import { runPageRead } from './agent-browser-page-read-lane'

const EFFECTS_SNAPSHOT_TIMEOUT_MS = 5_000

export abstract class AgentBrowserBridgeActionEffects extends AgentBrowserBridgeShutdown {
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
      httpStatus: () => this.browserManager.getBrowserPageHttpStatus(browserPageId),
      authNoticeProfile: () => this.resolveAuthNoticeProfile(browserPageId),
      hasDeltaBaseline: () => {
        const session = this.sessions.get(sessionName)
        return session?.hasDeltaBaseline === true && !this.isDaemonIdledOut(session)
      },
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
