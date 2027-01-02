import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import type { RuntimeBrowserCommands } from '../../../runtime/browser/commands/browser-commands'
import { notifyRuntimeBrowserEngineTabsChanged } from '../../../runtime/browser/installation/runtime-browser-engine-tab-events'
import { BrowserError } from '../../../browser/browser-error'
import { assertUploadFilesExist } from '../../../browser/cdp/input/browser-upload-files'
import {
  agentBrowserEvalCommand,
  ExternalChromiumBrowserSession,
  type AgentBrowserTab,
  type ExternalChromiumLaunch
} from './external-chromium-browser-session'
import { normalizeBrowserNavigationUrl } from '#shared/browser/navigation/browser-url'
import { ExternalChromiumIntercepts } from './external-chromium-intercepts'
import { externalChromiumWaitOptions } from './external-chromium-command-arguments'
import {
  agentBrowserWaitArguments,
  splitAgentBrowserWait
} from '../../../browser/agent-browser/protocol/agent-browser-wait-arguments'
import { BROWSER_WAIT_DEFAULT_TIMEOUT_MS } from '#shared/browser/automation/browser-wait-timeout'
import type { ExternalChromiumPageRecord as PageRecord } from './external-chromium-tab-projection'
import { ExternalChromiumTabRegistry } from './external-chromium-tab-registry'
import { withExternalChromiumPageCdp } from './external-chromium-page-cdp'
import {
  createSelectorCheckingSession,
  runExternalChromiumPageInput,
  type PageInputSession
} from './external-chromium-page-input'
import {
  runExternalChromiumCommandTrackingFrame,
  runExternalChromiumHistoryOrReload
} from './external-chromium-frame-scope'
import { captureExternalChromiumSnapshot } from './external-chromium-snapshot-fallback'
import {
  createRecheckingPageSession,
  type ExternalChromiumCommandBudgetOptions
} from './external-chromium-command-budget'
import { ExpectedPageUrlGuard } from '../../../browser/cdp/input/browser-expected-page-url'

const AgentBrowserCurrentUrl = lazyZodSchema(() => z.object({ url: z.string() }))

export class ExternalChromiumBrowserProcess {
  private readonly session: ExternalChromiumBrowserSession
  private readonly tabs: ExternalChromiumTabRegistry
  private readonly childFrameScopedPages = new Set<string>()
  private readonly intercepts = new ExternalChromiumIntercepts()
  private readonly heldButtons = { mask: 0 }
  private queue: Promise<void> = Promise.resolve()
  private available = false

  constructor(agentBrowserPath: string, launch: ExternalChromiumLaunch, statePath: string) {
    const onLaunch = (relaunched: boolean): void => {
      this.tabs.resetOffline(relaunched)
      if (!relaunched) {
        this.intercepts.clear()
      }
    }
    this.session = new ExternalChromiumBrowserSession(agentBrowserPath, launch, statePath, onLaunch)
    this.tabs = new ExternalChromiumTabRegistry(
      this.session,
      (agentPageId) => this.childFrameScopedPages.delete(agentPageId),
      () => this.childFrameScopedPages.clear(),
      notifyRuntimeBrowserEngineTabsChanged
    )
  }

  async start(signal?: AbortSignal): Promise<void> {
    const activeTabId = await this.session.start(signal)
    signal?.throwIfAborted()
    this.tabs.initialize(activeTabId)
    this.available = true
  }

  createCommands(host: RuntimeBrowserCommandHost): RuntimeBrowserCommands {
    return new Proxy({} as RuntimeBrowserCommands, {
      // Startup checks membership before resolving commands dynamically.
      has: (_target, property) => typeof property === 'string' && property !== 'then',
      get: (_target, property) => {
        if (property === 'then' || typeof property !== 'string') {
          return undefined
        }
        return (...args: unknown[]) => this.enqueue(() => this.invoke(host, property, args))
      }
    })
  }
  isAvailable(): boolean {
    return this.available
  }

  getWorktreeIdForTab(browserPageId: string): string | undefined {
    return this.tabs.getWorktreeIdForTab(browserPageId)
  }

  async stop(): Promise<void> {
    this.available = false
    await this.enqueue(async () => {
      await this.session.stop()
      this.tabs.clear()
      this.intercepts.clear()
      this.childFrameScopedPages.clear()
      this.heldButtons.mask = 0
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation)
    this.queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private async invoke(
    host: RuntimeBrowserCommandHost,
    method: string,
    args: unknown[]
  ): Promise<unknown> {
    const params = (args[0] ?? {}) as Record<string, unknown>
    if (method === 'browserTabCreate') {
      return this.tabs.createTab(host, params)
    }
    if (method === 'browserTabList') {
      return this.tabs.listTabs(host, params)
    }
    if (method === 'browserTabShow') {
      return { tab: await this.tabs.describeTab(host, params) }
    }
    if (method === 'browserTabCurrent') {
      return { tab: await this.tabs.currentTab(host, params) }
    }
    if (method === 'browserTabSwitch') {
      return this.tabs.switchTab(host, params)
    }
    if (method === 'browserTabClose') {
      return this.tabs.closeTab(host, params)
    }
    // Every page here is on the one default profile, so switching to it is a no-op as on the desktop.
    if (method === 'browserTabSetProfile' && params.profileId === 'default') {
      const tab = await this.tabs.describeTab(host, params)
      return { browserPageId: tab.browserPageId, profileId: 'default', profileLabel: 'Default' }
    }
    if (
      method.startsWith('browserProfile') ||
      method === 'browserTabSetProfile' ||
      method === 'browserTabProfileClone'
    ) {
      throw new BrowserError(
        'browser_profile_unavailable',
        'Browser profile import and switching require the desktop Electron provider.'
      )
    }
    if (method === 'browserTabProfileShow') {
      const tab = await this.tabs.describeTab(host, params)
      return {
        browserPageId: tab.browserPageId,
        worktreeId: tab.worktreeId,
        profileId: 'default',
        profileLabel: 'Default'
      }
    }
    if (method === 'browserScreencast') {
      throw new BrowserError(
        'browser_screencast_unavailable',
        'This browser provider does not offer screencast.'
      )
    }
    if (method === 'browserProceedCertificate') {
      throw new BrowserError(
        'browser_certificate_trust_unavailable',
        'This browser provider cannot override certificate failures.'
      )
    }

    const page = await this.tabs.resolveTargetPage(host, params)
    const { url: beforeUrl, targetId } = (await this.selectPage(page)) ?? {}
    if (typeof params.expectUrl !== 'string') {
      return this.runOnPage(this.session, page, method, params, {
        beforeUrl,
        targetId
      })
    }
    const guard = new ExpectedPageUrlGuard(params.expectUrl, page.publicPageId)
    const verifyExpectedUrl = this.expectedUrlVerifier(guard, page, method)
    const rechecking = createRecheckingPageSession(this.session, verifyExpectedUrl)
    return guard.withReceipt(
      await this.runOnPage(rechecking, page, method, params, { verifyExpectedUrl, beforeUrl })
    )
  }

  private async selectPage(page: PageRecord): Promise<AgentBrowserTab | undefined> {
    const { switched, tab } = await this.tabs.selectPage(page.agentPageId)
    if (switched) {
      this.childFrameScopedPages.clear()
    }
    return tab
  }

  private expectedUrlVerifier(
    guard: ExpectedPageUrlGuard,
    page: PageRecord,
    method: string
  ): (options?: ExternalChromiumCommandBudgetOptions) => Promise<void> {
    return async (options) => {
      // Unlike `tab`, `get url` waits out a navigation still replacing the document, and so would
      // wait forever on a dialog, which blocks the page and any navigation with it.
      const { url } = AgentBrowserCurrentUrl.parse(
        method === 'browserDialogAccept' || method === 'browserDialogDismiss'
          ? await this.tabs.describePage(page)
          : await this.session.run(['get', 'url'], options)
      )
      guard.verifyStep([url])
    }
  }

  private async runOnPage(
    session: PageInputSession,
    page: PageRecord,
    method: string,
    params: Record<string, unknown>,
    options: { verifyExpectedUrl?: () => Promise<void>; beforeUrl?: string; targetId?: string }
  ): Promise<unknown> {
    const { verifyExpectedUrl, beforeUrl, targetId } = options
    if (method === 'browserSnapshot') {
      return captureExternalChromiumSnapshot({
        session: this.session,
        page,
        params,
        describePageFromTabs: (tabs) => this.tabs.describePageFromTabs(page, tabs),
        beforeUrl,
        skipDomFallback: this.childFrameScopedPages.has(page.agentPageId)
      })
    }
    if (method === 'browserScreenshot') {
      return this.session.screenshot(params, false)
    }
    if (method === 'browserFullScreenshot') {
      return this.session.screenshot(params, true)
    }
    if (method === 'browserPdf') {
      return this.session.pdf()
    }
    if (method === 'browserGoto') {
      const url = normalizeBrowserNavigationUrl(String(params.url ?? ''))
      if (!url) {
        throw new BrowserError(
          'invalid_argument',
          `Unsupported browser URL: ${String(params.url ?? '')}`
        )
      }
      const result = await session.run(['open', url])
      this.childFrameScopedPages.delete(page.agentPageId)
      return result
    }
    if (method === 'browserEval') {
      return session.run(agentBrowserEvalCommand(String(params.expression ?? '')))
    }
    if (method === 'browserInterceptEnable') {
      return this.intercepts.enable(session, params, targetId)
    }
    if (method === 'browserWait') {
      const options = externalChromiumWaitOptions(params)
      const waits = splitAgentBrowserWait(options)
      const deadline = performance.now() + (options.timeout ?? BROWSER_WAIT_DEFAULT_TIMEOUT_MS)
      for (const [index, wait] of waits.entries()) {
        if (index > 0) {
          // A popup opened during the previous wait becomes agent-browser's active tab.
          await this.selectPage(page)
        }
        const timeout = Math.max(1, Math.ceil(deadline - performance.now()))
        const { args, processTimeoutMs } = agentBrowserWaitArguments(
          waits.length > 1 ? { ...wait, timeout } : wait
        )
        await this.session.run(args, { timeoutMs: processTimeoutMs })
      }
      return { waited: true }
    }
    const { what, element, selector, from, to } = params
    if (what !== 'title' && what !== 'url' && what !== 'cdp-url') {
      session = createSelectorCheckingSession(session, [element, selector, from, to])
    }
    const input = await runExternalChromiumPageInput(session, method, params, {
      withPageCdp: (run) =>
        withExternalChromiumPageCdp(session, this.session, page.agentPageId, (send) => run(send)),
      verifyExpectedUrl,
      heldButtons: this.heldButtons,
      childFrameScoped: this.childFrameScopedPages.has(page.agentPageId)
    })
    if (input !== null) {
      return input
    }
    if (method === 'browserReload' && params.ignoreCache === true) {
      throw new BrowserError(
        'browser_command_unavailable',
        'This browser provider cannot reload without the cache.'
      )
    }
    if (method === 'browserCookieGet' && typeof params.url === 'string' && params.url.length > 0) {
      const { getCookiesForUrl, normalizeCookieGetUrl } =
        await import('../../../browser/cookies/browser-cookie-get-by-url')
      const targetUrl = normalizeCookieGetUrl(params.url)
      // agent-browser's `cookies get` takes no URL filter and reads only the active tab's cookies.
      return withExternalChromiumPageCdp(session, this.session, page.agentPageId, (send) =>
        getCookiesForUrl(send, targetUrl)
      )
    }
    if (method === 'browserCookieDelete') {
      // agent-browser's `cookies clear` ignores filters and wipes the whole jar, as on the desktop.
      return withExternalChromiumPageCdp(
        session,
        this.session,
        page.agentPageId,
        async (send, tab) => {
          const { deleteCookieByName } =
            await import('../../../browser/cookies/browser-cookie-delete-by-name')
          return deleteCookieByName(send, String(params.name ?? ''), {
            domain: typeof params.domain === 'string' ? params.domain : undefined,
            url: typeof params.url === 'string' ? params.url : undefined,
            pageUrl: tab.url
          })
        }
      )
    }
    if (method === 'browserBack' || method === 'browserForward' || method === 'browserReload') {
      return runExternalChromiumHistoryOrReload({
        session,
        browserSession: this.session,
        scopedPages: this.childFrameScopedPages,
        page,
        method,
        describePage: () => this.tabs.describePage(page)
      })
    }

    if (method === 'browserUpload') {
      const files: unknown[] = Array.isArray(params.files) ? params.files : []
      await assertUploadFilesExist(files.map(String))
    }
    const toggled = method === 'browserSetOffline' && params.state == null
    if (toggled && verifyExpectedUrl) {
      // The URL check can relaunch Chromium. Choose the direction only after that check.
      await verifyExpectedUrl()
      session = this.session
    }
    return runExternalChromiumCommandTrackingFrame(
      session,
      this.childFrameScopedPages,
      this.heldButtons,
      page.agentPageId,
      method,
      params,
      this.intercepts,
      this.tabs.offlineMode(page),
      (offline) => this.tabs.recordOfflineChange(page, offline, toggled)
    )
  }
}
