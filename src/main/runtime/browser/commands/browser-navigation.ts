import type {
  BrowserBackResult,
  BrowserClickResult,
  BrowserFindInPageResult,
  BrowserGotoResult,
  BrowserReloadResult,
  BrowserStopResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { BrowserPageZoomDirection } from '../../../../shared/browser/site-settings/browser-page-zoom'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../../../shared/browser/site-settings/browser-site-display'
import { normalizeBrowserNavigationUrl } from '../../../../shared/browser/navigation/browser-url'
import { BrowserError } from '../../../browser/browser-error'
import { getClickDelivery } from '../../../browser/click-delivery'
import type {
  BrowserCommandTargetParams,
  RuntimeBrowserCommandHost
} from './browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'

export class RuntimeBrowserNavigation {
  constructor(
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      'getAvailableAuthoritativeWindowId' | 'notifyHeadlessBrowserSessionTabsChanged'
    >,
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      'requireAgentBrowserBridge' | 'resolveBrowserCommandTarget' | 'notifyRendererNavigation'
    >
  ) {}

  async browserClick(
    params: { element: string } & BrowserCommandTargetParams
  ): Promise<BrowserClickResult> {
    const delivery = getClickDelivery()
    delivery?.queue()
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const bridge = this.targets.requireAgentBrowserBridge()
    const pageId = target.browserPageId ?? bridge.getActivePageId(target.worktreeId)
    const result = await bridge.click(params.element, target.worktreeId, target.browserPageId)
    // Publish click-driven navigation even for non-active pages.
    const page = pageId && bridge.getPageInfo(target.worktreeId, pageId)
    if (page) {
      this.targets.notifyRendererNavigation(page.browserPageId, page.url, page.title)
    }
    if (delivery) {
      delivery.urlAfter = page ? page.url : null
    }
    return result
  }

  async browserGoto(
    params: { url: string } & BrowserCommandTargetParams,
    caller?: { pairedDeviceId?: string; clientKind?: 'mobile' | 'runtime' }
  ): Promise<BrowserGotoResult> {
    const isPairedOrRemoteCaller = Boolean(
      caller?.pairedDeviceId || caller?.clientKind === 'mobile' || caller?.clientKind === 'runtime'
    )
    if (
      isPairedOrRemoteCaller &&
      (/^file:/i.test(params.url.trim()) ||
        normalizeBrowserNavigationUrl(params.url)?.startsWith('file:'))
    ) {
      throw new BrowserError(
        'invalid_argument',
        'Paired or remote browser navigation cannot open file: URLs.'
      )
    }
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const bridge = this.targets.requireAgentBrowserBridge()
    const pageId = bridge.getActivePageId(target.worktreeId, target.browserPageId)
    const result = await bridge.goto(params.url, target.worktreeId, target.browserPageId)
    if (pageId) {
      this.targets.notifyRendererNavigation(pageId, result.url, result.title)
    }
    if (this.host.getAvailableAuthoritativeWindowId() === null && target.worktreeId) {
      this.host.notifyHeadlessBrowserSessionTabsChanged?.(target.worktreeId)
    }
    return result
  }

  browserBack(params: BrowserCommandTargetParams): Promise<BrowserBackResult> {
    return this.navigateHistory(params, 'back')
  }

  browserForward(params: BrowserCommandTargetParams): Promise<BrowserBackResult> {
    return this.navigateHistory(params, 'forward')
  }

  private async navigateHistory(
    params: BrowserCommandTargetParams,
    direction: 'back' | 'forward'
  ): Promise<BrowserBackResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const bridge = this.targets.requireAgentBrowserBridge()
    // Read before awaiting: the bridge fixes the navigated page at enqueue, and a tab switch may land meanwhile.
    const pageId = bridge.getActivePageId(target.worktreeId, target.browserPageId)
    const result =
      direction === 'back'
        ? await bridge.back(target.worktreeId, target.browserPageId)
        : await bridge.forward(target.worktreeId, target.browserPageId)
    if (pageId) {
      this.targets.notifyRendererNavigation(pageId, result.url, result.title)
    }
    return result
  }

  async browserReload(
    params: BrowserCommandTargetParams & { ignoreCache?: boolean }
  ): Promise<BrowserReloadResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const bridge = this.targets.requireAgentBrowserBridge()
    const pageId = bridge.getActivePageId(target.worktreeId, target.browserPageId)
    const result = await bridge.reload(target.worktreeId, target.browserPageId, {
      ignoreCache: params.ignoreCache === true
    })
    if (pageId) {
      this.targets.notifyRendererNavigation(pageId, result.url, result.title)
    }
    return result
  }

  async browserZoom(
    params: { direction: BrowserPageZoomDirection } & BrowserCommandTargetParams
  ): Promise<BrowserPageSiteDisplay | null> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .zoom(params.direction, target.worktreeId, target.browserPageId)
  }

  async browserSiteDisplay(
    params: BrowserCommandTargetParams
  ): Promise<BrowserPageSiteDisplay | null> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .siteDisplay(target.worktreeId, target.browserPageId)
  }

  async browserSetSiteColorScheme(
    params: { colorScheme: BrowserSiteColorScheme | null } & BrowserCommandTargetParams
  ): Promise<BrowserPageSiteDisplay | null> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .setSiteColorScheme(params.colorScheme, target.worktreeId, target.browserPageId)
  }

  async browserSetSiteFitWidth(
    params: { fitWidth: boolean } & BrowserCommandTargetParams
  ): Promise<BrowserPageSiteDisplay | null> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .setSiteFitWidth(params.fitWidth, target.worktreeId, target.browserPageId)
  }

  async browserSetAudioMuted(
    params: { muted: boolean } & BrowserCommandTargetParams
  ): Promise<{ muted: boolean }> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .setAudioMuted(params.muted, target.worktreeId, target.browserPageId)
  }

  async browserStop(params: BrowserCommandTargetParams): Promise<BrowserStopResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets.requireAgentBrowserBridge().stop(target.worktreeId, target.browserPageId)
  }

  async browserFindInPage(
    params: { text: string; forward?: boolean; findNext?: boolean } & BrowserCommandTargetParams
  ): Promise<BrowserFindInPageResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .findInPage(
        params.text,
        { forward: params.forward, findNext: params.findNext },
        target.worktreeId,
        target.browserPageId
      )
  }

  async browserStopFindInPage(params: BrowserCommandTargetParams): Promise<{ stopped: true }> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .stopFindInPage(target.worktreeId, target.browserPageId)
  }
}
