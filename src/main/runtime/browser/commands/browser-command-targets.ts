import {
  claimBrowserMemoryPage,
  retainBrowserMemoryPageForAgent,
  waitForBrowserPageReady
} from '../../../browser/guest-lifecycle/browser-page-memory'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { BrowserSnapshotOptions } from '#shared/rpc-contract/browser/browser-observation-params'
import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import { BrowserError, BrowserPageDroppedError } from '../../../browser/browser-error'
import { browserSignInOrigin } from '../../../browser/guest-lifecycle/prompts/browser-http-auth-credentials'
import { browserPopupPageWebContentsId } from '../../../browser/guest-lifecycle/popups/browser-popup-page-id'
import { liveBrowserGuest } from '../../../browser/guest-lifecycle/live-browser-guest'
import { browserManager } from '../../../browser/guest-lifecycle/manager/browser-manager'
import {
  browserPageNotFound,
  browserPageUnlisted,
  hasListedHostBrowserPage,
  hasLiveRegisteredBrowserPage,
  hasLiveRegisteredBrowserTab
} from './browser-live-registered-pages'
import {
  waitForTabFirstLoad,
  waitForWorktreeTabRegistration
} from '../../../browser/guest-lifecycle/browser-tab-registration-wait'
import { whenBrowserMainWindowReady } from '../../../browser/guest-lifecycle/browser-main-window-readiness'
import type { BrowserSnapshotResult } from '#shared/browser/runtime/runtime-browser-contracts'
import type {
  BrowserCommandTargetParams,
  BrowserAnswerAdmission,
  RuntimeBrowserCommandHost,
  ResolvedBrowserCommandTarget,
  ResolvedBrowserPageWebContents
} from './browser-command-contracts'
import {
  createBrowserTargetWindowMessenger,
  waitForWindowTabRegistration
} from '../tabs/browser-target-window'
import { wakeBrowserClientPage } from '../../../browser/client-pages/lifecycle/browser-client-page-memory-registry'
import { resolveBrowserPageAlias } from '../tabs/browser-page-alias'
import { throwIfAdmissionAborted, untilAborted } from './browser-page-admission-cancel'

const MAIN_WINDOW_READY_WAIT_MS = 8_000

export class RuntimeBrowserCommandTargets {
  private readonly windowMessenger: ReturnType<typeof createBrowserTargetWindowMessenger>

  constructor(
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      | 'getAgentBrowserBridge'
      | 'resolveWorkspaceSelector'
      | 'getAuthoritativeWindowId'
      | 'ownerWindowKeyForBrowserTarget'
      | 'retireRuntimeOwnedBrowserSessionTab'
      | 'serveBrowserTabs'
      | 'hasStartableBrowserTab'
      | 'readBrowserTabBar'
    > &
      Partial<Pick<RuntimeBrowserCommandHost, 'getRuntimeBrowserPageRegistry'>>
  ) {
    this.windowMessenger = createBrowserTargetWindowMessenger(
      host,
      (id) => browserManager.getWorktreeIdForTab(id),
      () => whenBrowserMainWindowReady(MAIN_WINDOW_READY_WAIT_MS),
      MAIN_WINDOW_READY_WAIT_MS
    )
  }

  async withPageOperation<T>(
    params: BrowserCommandTargetParams,
    execute: (
      params: BrowserCommandTargetParams,
      admitAnswer?: BrowserAnswerAdmission
    ) => Promise<T>,
    mode: 'ordinary' | 'recover' | 'replace' | 'sign-in' | 'answer' = 'ordinary',
    signal?: AbortSignal
  ): Promise<T> {
    let release = params.page ? claimBrowserMemoryPage(params.page, 'operation') : null
    // An aborted operation stops waiting and releases its claim; the page's own load continues.
    const until = <R>(work: Promise<R>): Promise<R> => untilAborted(work, signal)
    try {
      const resolvedWorkspace = params.worktree
        ? await until(this.host.resolveWorkspaceSelector(params.worktree))
        : undefined
      const worktreeId = resolvedWorkspace?.id
      const requestedPage = resolveBrowserPageAlias(this.host, params.page, worktreeId)
      const effectiveParams =
        requestedPage !== params.page ? { ...params, page: requestedPage } : params
      if (requestedPage && requestedPage !== params.page) {
        release?.()
        release = claimBrowserMemoryPage(requestedPage, 'operation')
      }
      const bridge = this.host.getAgentBrowserBridge()
      if (
        requestedPage &&
        (bridge?.getRegisteredPageWebContentsId(requestedPage, worktreeId) !== undefined ||
          hasListedHostBrowserPage(this.host, worktreeId, requestedPage))
      ) {
        retainBrowserMemoryPageForAgent(requestedPage)
      }
      if (mode === 'answer') {
        const admitAnswer: BrowserAnswerAdmission = (resolved) => {
          let target: ResolvedBrowserPageWebContents
          try {
            target = this.resolveBrowserPageWebContents(resolved.worktreeId, resolved.browserPageId)
          } catch {
            return resolved
          }
          release ??= claimBrowserMemoryPage(target.browserPageId, 'operation')
          retainBrowserMemoryPageForAgent(target.browserPageId)
          return { ...resolved, browserPageId: target.browserPageId }
        }
        return await execute(effectiveParams, admitAnswer)
      }
      let browserPageId =
        requestedPage ??
        (bridge && this.coldRoutedPageId(bridge, worktreeId)) ??
        bridge?.getActivePageId(worktreeId)
      if (!browserPageId && bridge) {
        await until(this.resolveBrowserWorktreeId(effectiveParams.worktree))
        browserPageId = bridge.getActivePageId(worktreeId) ?? undefined
      }
      if (!browserPageId) {
        throwIfAdmissionAborted(signal)
        return await execute(effectiveParams)
      }
      release ??= claimBrowserMemoryPage(browserPageId, 'operation')
      await until(
        this.ensureBrowserPageActive(worktreeId, browserPageId, {
          hostId: resolvedWorkspace?.hostId
        })
      )
      const target = this.resolveBrowserPageWebContents(worktreeId, browserPageId)
      retainBrowserMemoryPageForAgent(browserPageId)
      if (mode !== 'sign-in') {
        await until(waitForBrowserPageReady(browserPageId, target.webContents, mode))
      } else if (!browserSignInOrigin(target.webContents, browserManager)) {
        await until(waitForBrowserPageReady(browserPageId, target.webContents))
      }
      throwIfAdmissionAborted(signal)
      return await execute(effectiveParams)
    } finally {
      release?.()
    }
  }

  requireAgentBrowserBridge(): AgentBrowserBridge {
    const bridge = this.host.getAgentBrowserBridge()
    if (!bridge) {
      throw new BrowserError('browser_no_tab', 'No browser session is active')
    }
    return bridge
  }

  retireGhostBrowserSessionRow(
    worktreeId: string | undefined,
    browserPageId: string
  ): boolean | Promise<boolean> {
    // A freed or not-yet-restarted serve page is closed by its saved tab, even when only the page is named.
    const owner =
      worktreeId ??
      (this.host.serveBrowserTabs
        ? this.host.serveBrowserTabs.savedWorktreeOf(browserPageId)
        : this.host
            .readBrowserTabBar?.(undefined)
            ?.find((tab) => !tab.clientHosted && tab.browserPageId === browserPageId)?.worktreeId)
    if (owner === undefined) {
      return false
    }
    const retired = this.host.retireRuntimeOwnedBrowserSessionTab?.(owner, browserPageId)
    return retired instanceof Promise ? retired : retired === true
  }

  // A freed routed page is still the target, so restore it rather than act on a live sibling.
  private coldRoutedPageId(
    bridge: AgentBrowserBridge,
    worktreeId: string | undefined
  ): string | undefined {
    const routedPageId = bridge.getRoutedPageId(worktreeId)
    const cold =
      routedPageId !== null &&
      bridge.getRegisteredPageWebContentsId(routedPageId) === undefined &&
      hasListedHostBrowserPage(this.host, worktreeId, routedPageId)
    return cold ? routedPageId : undefined
  }

  // Resolve CLI selectors to the repoId::path keys the bridge uses.
  async resolveBrowserWorktreeId(selector?: string): Promise<string | undefined> {
    return (await this.resolveBrowserCommandTarget({ worktree: selector })).worktreeId
  }

  async resolveBrowserCommandTarget(
    params: BrowserCommandTargetParams,
    options: { waitForFirstLoad?: boolean; passive?: boolean } = {}
  ): Promise<ResolvedBrowserCommandTarget> {
    const rawPage =
      typeof params.page === 'string' && params.page.length > 0 ? params.page : undefined
    const resolved = params.worktree
      ? await this.host.resolveWorkspaceSelector(params.worktree)
      : undefined
    const worktreeId = resolved?.id
    const hostId = resolved?.hostId
    const bridge = this.host.getAgentBrowserBridge()
    if (!rawPage && !options.passive) {
      if (bridge && !hasLiveRegisteredBrowserTab(bridge, worktreeId)) {
        try {
          await this.ensureBrowserWorktreeActive(worktreeId, hostId)
        } catch {}
      }
      return { worktreeId, ...(hostId ? { hostId } : {}) }
    }
    const browserPageId = resolveBrowserPageAlias(this.host, rawPage, worktreeId)
    // Popups never register, so waking for a closed one only stalls; a passive lookup never wakes.
    if (
      browserPageId &&
      !options.passive &&
      bridge &&
      browserPopupPageWebContentsId(browserPageId) === null &&
      !hasLiveRegisteredBrowserPage(bridge, worktreeId, browserPageId)
    ) {
      try {
        await this.ensureBrowserPageActive(worktreeId, browserPageId, { ...options, hostId })
      } catch (error) {
        if (error instanceof BrowserPageDroppedError) {
          throw error
        }
      }
    }
    return { worktreeId, ...(hostId ? { hostId } : {}), browserPageId }
  }

  resolveBrowserPageWebContents(
    worktreeId: string | undefined,
    browserPageId: string | undefined
  ): ResolvedBrowserPageWebContents {
    const bridge = this.requireAgentBrowserBridge()
    const resolvedPageId = browserPageId ?? bridge.getActivePageId(worktreeId)
    if (!resolvedPageId) {
      throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
    }
    const webContentsId = bridge.getRegisteredPageWebContentsId(resolvedPageId, worktreeId)
    if (webContentsId == null) {
      const scope = worktreeId ? ' in this worktree' : ''
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${resolvedPageId} was not found${scope}`
      )
    }
    const guest = liveBrowserGuest(webContentsId)
    if (!guest) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${resolvedPageId} is no longer available`
      )
    }
    return { browserPageId: resolvedPageId, webContents: guest }
  }

  // Mount under a hidden visibility lease so automation cannot steal the visible pane.
  private async ensureBrowserWorktreeActive(
    worktreeId: string | undefined,
    hostId?: ExecutionHostId
  ): Promise<void> {
    if (await this.host.serveBrowserTabs?.start(worktreeId, undefined)) {
      return
    }
    // With no saved tab the window mounts nothing, so the wait could only time out (#20434).
    const saved =
      this.host.hasStartableBrowserTab?.(worktreeId) ??
      this.host.serveBrowserTabs?.hasStartable(worktreeId)
    if ((saved instanceof Promise ? await saved : saved) === false) {
      return
    }
    await this.windowMessenger.activateView({
      ...(worktreeId ? { worktreeId } : {}),
      ...(hostId ? { hostId } : {})
    })
    // Await registerGuest rather than guessing a fixed mount delay.
    await waitForWorktreeTabRegistration(worktreeId)
  }

  async ensureBrowserPageActive(
    worktreeId: string | undefined,
    browserPageId: string,
    options: { waitForFirstLoad?: boolean; hostId?: ExecutionHostId } = {}
  ): Promise<void> {
    const bridge = this.host.getAgentBrowserBridge()
    if (bridge && hasLiveRegisteredBrowserPage(bridge, worktreeId, browserPageId)) {
      return
    }
    // A This-device page Memory Saver freed is remade on use, e.g. a phone opening it through here.
    if (await wakeBrowserClientPage(browserPageId)) {
      return
    }
    const notFound = (): BrowserError => browserPageNotFound(browserPageId, worktreeId)
    // start() waits for a page still opening.
    const opening = this.host.serveBrowserTabs?.isStarting(browserPageId) === true
    if (
      browserPopupPageWebContentsId(browserPageId) !== null ||
      browserPageUnlisted(this.host, worktreeId, browserPageId)
    ) {
      throw notFound()
    }
    try {
      const startedSavedPage = await this.host.serveBrowserTabs?.start(worktreeId, browserPageId)
      // A start that failed or was cancelled leaves no page; no window holds one either.
      if (opening && !startedSavedPage) {
        throw notFound()
      }
      if (!startedSavedPage) {
        const mount = (): Promise<void> =>
          this.windowMessenger.activateView({
            ...(worktreeId ? { worktreeId } : {}),
            ...(options.hostId ? { hostId: options.hostId } : {}),
            browserPageId
          })
        await mount()
        await waitForWindowTabRegistration(this.host, browserPageId, mount)
      }
      // A switched-to tab or a woken serve page should read like one open all along; streaming panes must not wait.
      if (options.waitForFirstLoad ?? startedSavedPage === true) {
        await waitForTabFirstLoad(browserPageId)
      }
    } catch (error) {
      throw error instanceof BrowserPageDroppedError ? error : notFound()
    }
  }

  // Automation may bypass Electron navigation events; publish authoritative URL/title updates.
  notifyRendererNavigation(browserPageId: string, url: string, title: string): void {
    this.windowMessenger.navigation(browserPageId, url, title)
  }

  // Scope --focus to its worktree so parallel agents cannot move each other's view.
  notifyRendererBrowserPaneFocus(worktreeId: string | undefined, browserPageId: string): void {
    this.windowMessenger.paneFocus(worktreeId, browserPageId)
  }

  async browserSnapshot(
    params: BrowserSnapshotOptions & BrowserCommandTargetParams
  ): Promise<BrowserSnapshotResult> {
    const target = await this.resolveBrowserCommandTarget(params)
    return this.requireAgentBrowserBridge().snapshot(
      target.worktreeId,
      target.browserPageId,
      params
    )
  }
}
