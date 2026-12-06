import { randomUUID } from 'node:crypto'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../shared/browser/navigation/browser-url'
import { createBrowserTabInRenderer } from './browser-tab-renderer-create'
import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { BrowserPageCreationPlacement } from '../../../../shared/browser/client-hosting/browser-client-host-placement'
import type { BrowserTabSplitDirection } from '../../../../shared/browser/workspaces/browser-tab-split-direction'
import {
  publishCreatedBrowserSessionTab,
  resolveBrowserTabCreateFocus,
  type BrowserTabCreateFocusResolution
} from './browser-tab-create-publication'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'
import { BrowserError } from '../../../browser/browser-error'
import { waitForTabRegistration } from '../../../ipc/browser/browser-tab-registration-wait'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from '../commands/browser-command-targets'
import {
  assertClientOpenableUrl,
  createBrowserClientPage,
  createBrowserPageOnPairedHost
} from '../client-pages/browser-client-page-opening'
import {
  openBrowserUrlOnClient,
  opensOnPairedDesktop
} from '../client-pages/server-agent-tab-placement'

type BrowserTabCreateRequest = {
  url?: string
  worktree?: string
  page?: string
  profileId?: string
  waitForRegistration?: boolean
  activate?: boolean
  navigation?: RuntimeNavigationTarget
  targetGroupId?: string
  placement?: BrowserPageCreationPlacement
  split?: BrowserTabSplitDirection
  splitFromTabId?: string
  /** Layout owner: the server tab the new tab follows in its group. */
  afterTabId?: string
  /** Layout owner: an existing tab the page joins instead of opening a new tab. */
  browserTabId?: string
}

type BrowserTabCreateCaller = {
  pairedDeviceId?: string
  clientKind?: 'mobile' | 'runtime'
  selectsHostList?: boolean
  agent?: true
  opensPageLink?: boolean
  /** Only screens showing this terminal tab follow the new tab; the rest just list it. */
  followsFromTabId?: string
  signal?: AbortSignal
}

export class RuntimeBrowserTabCreation {
  constructor(
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      | 'getAgentBrowserBridge'
      | 'resolveBrowserWorkspace'
      | 'resolveBrowserNetworkExecutionHost'
      | 'getBrowserHostLeaseRegistry'
      | 'getBrowserHostRequestRegistry'
      | 'getPairedDeviceName'
      | 'getRuntimeBrowserPageRegistry'
      | 'getAvailableAuthoritativeWindowId'
      | 'getOffscreenBrowserBackend'
      | 'getAuthoritativeWindowId'
      | 'markHeadlessBrowserSessionTabActive'
      | 'notifyHeadlessBrowserSessionTabsChanged'
      | 'notifyBrowserPageList'
      | 'serveBrowserTabs'
    >,
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      'requireAgentBrowserBridge' | 'notifyRendererNavigation'
    >
  ) {}

  async browserTabCreate(
    requested: BrowserTabCreateRequest,
    caller?: BrowserTabCreateCaller
  ): Promise<{ browserPageId: string }> {
    // A host with no window has no layout to split: its tab opens plain, here or on a paired desktop.
    const params =
      requested.split &&
      requested.placement?.kind !== 'client' &&
      this.host.getAvailableAuthoritativeWindowId() === null
        ? { ...requested, split: undefined, splitFromTabId: undefined }
        : requested
    const url = params.url ?? 'about:blank'
    const isPairedOrRemoteCaller = Boolean(
      caller?.pairedDeviceId || caller?.clientKind === 'mobile' || caller?.clientKind === 'runtime'
    )
    if (
      isPairedOrRemoteCaller &&
      (/^file:/i.test(url.trim()) || normalizeBrowserNavigationUrl(url)?.startsWith('file:'))
    ) {
      throw new BrowserError(
        'invalid_argument',
        'Paired or remote browser tab creation cannot open file: URLs.'
      )
    }
    const focus = resolveBrowserTabCreateFocus({
      activate: params.activate,
      navigation: params.navigation,
      clientKind: caller?.clientKind,
      selectsHostList: caller?.selectsHostList
    })
    // #21353: every placement must accept folder workspaces.
    const worktree = params.worktree
      ? await this.host.resolveBrowserWorkspace(params.worktree)
      : undefined
    const worktreeId = worktree?.id
    const sessionPartition = browserSessionRegistry.resolveKnownPartition(params.profileId)
    if (!sessionPartition) {
      throw new BrowserError(
        'invalid_argument',
        `Browser profile ${params.profileId} was not found`
      )
    }
    // Why reject rather than ignore: a caller asking for a split pane should learn it got none.
    if (params.split && params.placement?.kind === 'client') {
      throw new BrowserError(
        'invalid_argument',
        'Opening a browser tab in a split pane needs an Orca desktop window on this host.'
      )
    }
    if (params.placement?.kind === 'client') {
      return createBrowserClientPage(
        this.host,
        { ...params, placement: params.placement },
        {
          worktree,
          browserProfileId: params.profileId ?? browserSessionRegistry.getDefaultProfile().id,
          caller
        }
      )
    }
    // Headless hosts use offscreen WebContents because no renderer webview exists.
    if (this.host.getAvailableAuthoritativeWindowId() === null) {
      const offscreen = this.host.getOffscreenBrowserBackend()
      const createOffscreen = async (): Promise<{ browserPageId: string }> => {
        if (!offscreen) {
          throw new BrowserError('browser_error', 'This host does not support browser panes.')
        }
        return this.createOffscreenTab(offscreen, params, caller, url, worktreeId, focus)
      }
      // A desktop on "Server (streamed)" declines when asked, so agent tabs keep streaming from here.
      if (opensOnPairedDesktop(this.host, params, caller, offscreen !== null)) {
        return createBrowserPageOnPairedHost(
          this.host,
          params,
          params.profileId ?? browserSessionRegistry.getDefaultProfile().id,
          offscreen ? createOffscreen : undefined,
          caller?.signal
        )
      }
      return createOffscreen()
    }
    const { browserPageId } = await createBrowserTabInRenderer(
      this.host,
      redactKagiSessionToken(url),
      worktreeId,
      params.profileId,
      params.profileId ? sessionPartition : undefined,
      focus.focusesHost,
      params.page,
      undefined,
      params.split ? { direction: params.split, fromTabId: params.splitFromTabId } : undefined,
      undefined,
      // Switch point: a window's page joins, or follows, the tab a paired desktop named.
      ORCA_LAYOUT_OWNER_IS_MAIN
        ? { browserTabId: params.browserTabId, afterTabId: params.afterTabId }
        : undefined
    )

    // Wait for operability, but retain the created id if mounting times out.
    if (params.waitForRegistration !== false) {
      try {
        await waitForTabRegistration(browserPageId)
      } catch {
        // Later commands report a clear error if the created tab never mounts.
      }
    }

    const bridge = this.targets.requireAgentBrowserBridge()
    await publishCreatedBrowserSessionTab(this.host, {
      placementKind: 'renderer',
      browserPageId,
      worktreeId,
      focus,
      ...(caller?.pairedDeviceId ? { clientNavigationId: caller.pairedDeviceId } : {}),
      targetGroupId: params.targetGroupId
    })

    if (url && url !== 'about:blank') {
      const navigate = async (): Promise<void> => {
        // Nobody reads a new tab's effects, so its first load skips the settle.
        const result = await bridge.goto(url, worktreeId, browserPageId, {
          reportEffects: false,
          awaitFirstLoad: true
        })
        this.targets.notifyRendererNavigation(browserPageId, result.url, result.title)
        if (this.host.getAvailableAuthoritativeWindowId() === null && worktreeId) {
          this.host.notifyHeadlessBrowserSessionTabsChanged?.(worktreeId)
        }
      }
      if (params.waitForRegistration === true) {
        void navigate().catch(() => {})
        return { browserPageId }
      }
      try {
        await navigate()
      } catch {
        // Preserve the tab so callers can retry navigation with goto.
      }
    }

    return { browserPageId }
  }

  private async createOffscreenTab(
    offscreen: NonNullable<ReturnType<RuntimeBrowserCommandHost['getOffscreenBrowserBackend']>>,
    params: BrowserTabCreateRequest,
    caller: BrowserTabCreateCaller | undefined,
    url: string,
    worktreeId: string | undefined,
    focus: BrowserTabCreateFocusResolution
  ): Promise<{ browserPageId: string }> {
    const startPage = (browserPageId?: string) =>
      offscreen.createTab({
        url,
        worktreeId,
        profileId: params.profileId,
        ...(browserPageId ? { browserPageId } : {})
      })
    const serveTabs = this.host.serveBrowserTabs
    // Switch point: main writes the tab under the page's id before the page starts.
    if (ORCA_LAYOUT_OWNER_IS_MAIN && worktreeId && serveTabs) {
      const pageId = params.page ?? randomUUID()
      const created = await serveTabs.openThenStart(
        {
          worktreeId,
          pageId,
          url,
          title: '',
          ...(params.profileId ? { profileId: params.profileId } : {}),
          ...(params.targetGroupId ? { groupId: params.targetGroupId } : {}),
          ...(params.afterTabId ? { afterTabId: params.afterTabId } : {}),
          ...(params.browserTabId ? { browserTabId: params.browserTabId } : {})
        },
        () => startPage(pageId)
      )
      return this.publishOffscreenTab(created.browserPageId, params, caller, worktreeId, focus)
    }
    const created = await startPage(params.page)
    if (worktreeId) {
      serveTabs?.opened({
        worktreeId,
        pageId: created.browserPageId,
        url,
        title: '',
        ...(params.profileId ? { profileId: params.profileId } : {}),
        ...(params.targetGroupId ? { groupId: params.targetGroupId } : {})
      })
    }
    return this.publishOffscreenTab(created.browserPageId, params, caller, worktreeId, focus)
  }

  private async publishOffscreenTab(
    browserPageId: string,
    params: BrowserTabCreateRequest,
    caller: BrowserTabCreateCaller | undefined,
    worktreeId: string | undefined,
    focus: BrowserTabCreateFocusResolution
  ): Promise<{ browserPageId: string }> {
    await publishCreatedBrowserSessionTab(this.host, {
      placementKind: 'offscreen',
      browserPageId,
      worktreeId,
      focus,
      ...(caller?.pairedDeviceId ? { clientNavigationId: caller.pairedDeviceId } : {}),
      ...(caller?.opensPageLink ? { opensPageLink: true } : {}),
      ...(caller?.followsFromTabId ? { followsFromTabId: caller.followsFromTabId } : {}),
      targetGroupId: params.targetGroupId
    })
    return { browserPageId }
  }

  async browserOpenUrlOnClient(
    params: {
      url: string
      worktree: string
      fromTabId?: string
    },
    options?: { signal?: AbortSignal }
  ): Promise<{ browserPageId: string }> {
    const { url, worktree, fromTabId } = params
    // Local desktop terminals route CLI browser opens directly into an in-app tab.
    if (this.host.getAvailableAuthoritativeWindowId() !== null) {
      assertClientOpenableUrl(url)
      return this.browserTabCreate(
        { url, worktree, activate: true, waitForRegistration: true },
        { signal: options?.signal }
      )
    }
    // Phone-only servers have no desktop for BROWSER opens such as login links (#48645).
    // Only screens on the terminal that opened it follow, so a dev server's --open pulls nobody off another tab.
    const serverPage =
      this.host.getAvailableAuthoritativeWindowId() === null &&
      this.host.getOffscreenBrowserBackend()
        ? () =>
            this.browserTabCreate(
              {
                url,
                worktree,
                placement: { kind: 'server' },
                ...(fromTabId ? { activate: true, navigation: 'clients' as const } : {})
              },
              { signal: options?.signal, ...(fromTabId ? { followsFromTabId: fromTabId } : {}) }
            )
        : undefined
    return openBrowserUrlOnClient(this.host, params, options?.signal, serverPage)
  }
}
