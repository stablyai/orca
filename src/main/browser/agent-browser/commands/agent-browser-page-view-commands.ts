import { BrowserError } from '../../browser-error'
import type { BrowserPageZoomDirection } from '../../../../shared/browser/site-settings/browser-page-zoom'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../../../shared/browser/site-settings/browser-site-display'
import type { BrowserSiteDisplayController } from '../../site-settings/display/browser-site-display-controller'
import type { BrowserFindInPageResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import { resolveUnqueuedTarget, requireUnqueuedWebContents } from './agent-browser-unqueued-target'

const FIND_RESULT_TIMEOUT_MS = 5_000

/** A person's own view of a hosted page: zoom, color scheme, find and mute, which a remote pane drives through the runtime. */
export class AgentBrowserPageViewCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      'assertCommandAdmission' | 'browserManager' | 'getWebContents' | 'resolveCommandTarget'
    >
  ) {}

  zoom(
    direction: BrowserPageZoomDirection,
    worktreeId?: string,
    browserPageId?: string
  ): BrowserPageSiteDisplay | null {
    return this.runSiteDisplayCommand(worktreeId, browserPageId, (controller, guestId) =>
      controller.zoomPage(guestId, direction)
    )
  }

  siteDisplay(worktreeId?: string, browserPageId?: string): BrowserPageSiteDisplay | null {
    return this.runSiteDisplayCommand(worktreeId, browserPageId, (controller, guestId) =>
      controller.getPageDisplay(guestId)
    )
  }

  setSiteColorScheme(
    colorScheme: BrowserSiteColorScheme | null,
    worktreeId?: string,
    browserPageId?: string
  ): BrowserPageSiteDisplay | null {
    return this.runSiteDisplayCommand(worktreeId, browserPageId, (controller, guestId) =>
      controller.setColorScheme(guestId, colorScheme)
    )
  }

  setSiteFitWidth(
    fitWidth: boolean,
    worktreeId?: string,
    browserPageId?: string
  ): BrowserPageSiteDisplay | null {
    return this.runSiteDisplayCommand(worktreeId, browserPageId, (controller, guestId) =>
      controller.setFitWidth(guestId, fitWidth)
    )
  }

  // Not queued: how the page is shown is the person's view of it, not an action an agent's command waits on.
  private runSiteDisplayCommand(
    worktreeId: string | undefined,
    browserPageId: string | undefined,
    run: (
      controller: BrowserSiteDisplayController,
      guestId: number
    ) => BrowserPageSiteDisplay | null
  ): BrowserPageSiteDisplay | null {
    const { webContentsId } = resolveUnqueuedTarget(this.executor, worktreeId, browserPageId)
    const controller = this.executor.browserManager.getSiteDisplayController()
    return controller ? run(controller, webContentsId) : null
  }

  // Not queued: like zoom, find is the person's view of the page, not an action an agent's command waits on.
  async findInPage(
    text: string,
    options: { forward?: boolean; findNext?: boolean },
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserFindInPageResult> {
    const wc = requireUnqueuedWebContents(this.executor, worktreeId, browserPageId)
    return await new Promise<BrowserFindInPageResult>((resolve, reject) => {
      let requestId: number | null = null
      let latest: BrowserFindInPageResult | null = null
      const finish = (): void => {
        clearTimeout(timer)
        wc.removeListener('found-in-page', onFound)
        wc.removeListener('destroyed', onDestroyed)
      }
      const onFound = (_event: Electron.Event, result: Electron.Result): void => {
        if (result.requestId !== requestId) {
          return
        }
        latest = { activeMatchOrdinal: result.activeMatchOrdinal, matches: result.matches }
        if (result.finalUpdate) {
          finish()
          resolve(latest)
        }
      }
      const onDestroyed = (): void => {
        finish()
        reject(new BrowserError('browser_no_tab', 'Tab is no longer available'))
      }
      // Chromium can skip the final update when a newer search on the page supersedes this one.
      const timer = setTimeout(() => {
        finish()
        if (latest) {
          resolve(latest)
        } else {
          reject(new BrowserError('browser_error', 'Find in page did not answer.'))
        }
      }, FIND_RESULT_TIMEOUT_MS)
      wc.on('found-in-page', onFound)
      wc.once('destroyed', onDestroyed)
      try {
        requestId = wc.findInPage(text, options)
      } catch (error) {
        finish()
        reject(error)
      }
    })
  }

  stopFindInPage(worktreeId?: string, browserPageId?: string): { stopped: true } {
    requireUnqueuedWebContents(this.executor, worktreeId, browserPageId).stopFindInPage(
      'clearSelection'
    )
    return { stopped: true }
  }

  // Not queued: like find, muting is the person's view of the page, not an action an agent's command waits on.
  setAudioMuted(muted: boolean, worktreeId?: string, browserPageId?: string): { muted: boolean } {
    const wc = requireUnqueuedWebContents(this.executor, worktreeId, browserPageId)
    this.executor.browserManager.setGuestAudioMuted(wc, muted)
    return { muted }
  }
}
