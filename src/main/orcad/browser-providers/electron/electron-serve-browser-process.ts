import { BrowserError } from '../../../browser/browser-error'
import { openEngineTabWithGroupSplit } from '../../../runtime/browser/headless/serve-browser-page-open'
import { prepareSidecarAgentCookieApproval } from './electron-sidecar-cookie-approval'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import type { RuntimeBrowserCommands } from '../../../runtime/browser/commands/browser-commands'
import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { spawnProcess } from '@orca/process-host'
import { isProcessAlive } from '../../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { sendOrcadSidecarRequest } from '../orcad-sidecar-runtime-client'
import { browserWaitRequestTimeoutMs } from '../../../../shared/browser/automation/browser-wait-timeout'
import { launchElectronSidecarRuntime } from './electron-sidecar-launch'
import * as profileOps from './electron-sidecar-profile'
import * as schemas from './electron-sidecar-tab-schemas'
import {
  ElectronSidecarTabRegistry,
  type ElectronSidecarPage
} from './electron-sidecar-tab-registry'
import * as sessionTabs from './electron-sidecar-session-tabs'
import * as routing from './electron-sidecar-method-routing'

type SidecarRequest = (method: string, params: unknown) => Promise<unknown>
const EMPTY_SIDECAR_SESSION_TABS: readonly RuntimeMobileSessionBrowserTab[] = Object.freeze([])

export class ElectronServeBrowserProcess {
  private child: ReturnType<typeof spawnProcess> | null = null
  private metadata: RuntimeMetadata | null = null
  private readonly tabs = new ElectronSidecarTabRegistry()
  private readonly hosts = new Set<RuntimeBrowserCommandHost>()
  private sidecarCapabilities: readonly string[] = []
  private sidecarProfile: profileOps.ElectronSidecarProfile | null = null
  private readonly request = sendOrcadSidecarRequest

  constructor(
    private readonly executablePath: string,
    private readonly orcadUserDataPath: string
  ) {}

  async start(signal?: AbortSignal): Promise<void> {
    this.sidecarCapabilities = []
    signal?.throwIfAborted()
    await profileOps.launchOnElectronSidecarProfile(
      this.orcadUserDataPath,
      (profile) => this.launch(profile, signal),
      // Retry only an app that exited on its own, after this attempt is cleaned up.
      async () => (this.pid() === null && !signal?.aborted ? this.stop().then(() => true) : false)
    )
  }

  private async launch(
    profile: profileOps.ElectronSidecarProfile,
    signal?: AbortSignal
  ): Promise<void> {
    this.sidecarProfile = profile
    const launched = await launchElectronSidecarRuntime({
      executablePath: this.executablePath,
      profile,
      request: this.request,
      onSpawn: (child) => {
        this.child = child
      },
      signal
    })
    this.sidecarCapabilities = launched.capabilities
    this.metadata = launched.metadata
  }

  createCommands(host: RuntimeBrowserCommandHost): RuntimeBrowserCommands {
    this.hosts.add(host)
    return new Proxy({} as RuntimeBrowserCommands, {
      // Startup checks membership before resolving commands dynamically.
      has: (_target, property) => typeof property === 'string' && property !== 'then',
      get: (_target, prop) =>
        prop === 'then' || typeof prop !== 'string'
          ? undefined
          : (...args: unknown[]) => this.invoke(host, prop, args)
    })
  }
  /** Requests to the running sidecar, when it advertises `capability` (on a kept profile). */
  sidecarWith(capability: string, { persistent = false } = {}): SidecarRequest | null {
    const kept = !persistent || this.sidecarProfile?.persistent === true
    const { metadata } = this
    return metadata && kept && this.isAvailable() && this.sidecarCapabilities.includes(capability)
      ? (method, params) => this.request(metadata, method, params)
      : null
  }

  isAvailable(): boolean {
    return this.metadata !== null && isProcessAlive(this.metadata.pid)
  }

  private canStream(): boolean {
    return this.sidecarWith(BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY) !== null
  }

  private retirePage(host: RuntimeBrowserCommandHost, page: ElectronSidecarPage): void {
    this.tabs.delete(page)
    if (page.worktreeId) {
      host.retireRuntimeOwnedBrowserSessionTab?.(page.worktreeId, page.publicPageId)
    }
  }

  /** Projects live streamable sidecar pages as server-hosted workspace tabs. */
  sessionTabsForWorktree(worktreeId: string): readonly RuntimeMobileSessionBrowserTab[] {
    return this.tabs.hasPagesForWorktree(worktreeId) && this.canStream()
      ? sessionTabs.projectSidecarSessionTabs(this.tabs, worktreeId)
      : EMPTY_SIDECAR_SESSION_TABS
  }

  /** Single-probe reader for a synchronous multi-workspace pass (never hold across awaits). */
  createSessionTabsReader(): (worktreeId: string) => readonly RuntimeMobileSessionBrowserTab[] {
    return sessionTabs.createSidecarSessionTabsReader(this.tabs, () => this.canStream())
  }

  /** Read child exit state so recycled PIDs cannot identify an unrelated process. */
  pid(): number | null {
    const child = this.child
    return child?.pid && child.exitCode === null && child.signalCode === null ? child.pid : null
  }

  async stop(): Promise<void> {
    const childPid = this.pid()
    const { metadata, sidecarProfile: profile } = this
    const retiredPages = [...this.tabs.allPages()]
    this.child = null
    this.metadata = null
    this.sidecarCapabilities = []
    this.sidecarProfile = null
    this.tabs.clear()
    sessionTabs.retireSidecarPages(this.hosts, retiredPages)
    if (childPid !== null) {
      await profileOps.stopElectronSidecar(metadata?.pid ?? childPid)
    } else if (metadata) {
      // The child is gone, so its pids may be recycled; signal only a sidecar that still answers.
      await profileOps.stopAnsweringElectronSidecar(metadata)
    }
    if (profile && !profile.persistent) {
      // Windows helpers may briefly hold this temp profile; cleanup failure must not strand the instance lock.
      await removeTree(profile.path).catch((error: unknown) =>
        console.warn('[orcad] Electron browser sidecar data was not removed:', error)
      )
    }
  }

  private async invoke(
    host: RuntimeBrowserCommandHost,
    method: string,
    args: unknown[]
  ): Promise<unknown> {
    const metadata = this.metadata
    if (!metadata) {
      throw new BrowserError(
        BROWSER_UNAVAILABLE_ERROR_CODE,
        'The Electron browser provider is not running.'
      )
    }
    const original = (args[0] ?? {}) as Record<string, unknown>
    if (method === 'browserScreencast') {
      return sessionTabs.invokeElectronSidecarScreencast({
        host,
        metadata,
        tabs: this.tabs,
        canStream: this.canStream(),
        original,
        rawStream: args[1],
        onMissingPage: (page) => this.retirePage(host, page)
      })
    }
    // The sidecar is the installed app, which can be older and would drop expectUrl or positioned mouse x/y.
    routing.assertSidecarExpectUrlSupported(method, original, this.sidecarCapabilities)
    const worktreeId =
      typeof original.worktree === 'string'
        ? (await host.resolveBrowserWorkspace(original.worktree)).id
        : undefined
    const params = routing.buildSidecarRequestParams(original)
    const requestedPageId = typeof original.page === 'string' ? original.page : undefined
    if (method === 'browserTabCreate') {
      if (requestedPageId && this.tabs.find(requestedPageId)) {
        this.tabs.require(requestedPageId, worktreeId)
        return { browserPageId: requestedPageId }
      }
      // Sidecars mint their own IDs and have no layout; adopt requestedPageId and open as an offscreen server page.
      delete params.page
      params.placement = { kind: 'server' }
      sessionTabs.SIDECAR_CREATE_STRIPPED_KEYS.forEach((key) => delete params[key])
      let created: ReturnType<typeof schemas.SidecarBrowserPageResult.parse> | undefined
      const opened = await openEngineTabWithGroupSplit({
        host,
        worktreeId,
        requestedPageId,
        rawParams: original,
        start: async (adoptedPageId) => {
          const raw = await this.request(metadata, 'browser.tabCreate', params).catch((error) => {
            throw routing.rewriteSidecarExpectUrlError(error, (v) => this.tabs.rewriteResult(v))
          })
          created = schemas.SidecarBrowserPageResult.parse(raw)
          const page = this.tabs.register(created.browserPageId, adoptedPageId, worktreeId, {
            ...(typeof original.url === 'string' ? { url: original.url } : {}),
            ...(typeof original.profileId === 'string' ? { profileId: original.profileId } : {})
          })
          return { browserPageId: page.publicPageId }
        },
        stop: async (pageId) => {
          const page = this.tabs.find(pageId)
          if (page) {
            this.tabs.delete(page)
            await this.request(metadata, 'browser.tabClose', { page: page.sidecarPageId })
          }
        }
      })
      if (worktreeId && this.canStream() && created) {
        await sessionTabs.publishSidecarCreatedTab(
          host,
          worktreeId,
          opened.browserPageId,
          original,
          args[1]
        )
      }
      return created ? { ...created, browserPageId: opened.browserPageId } : opened
    }
    const requestedIndex = typeof original.index === 'number' ? original.index : undefined
    let rpcMethod = routing.electronSidecarRuntimeMethodName(method)
    // An older sidecar would drop `sites` and import every site; its own method makes it refuse.
    if (method === 'browserProfileImportFromBrowser' && Array.isArray(original.sites)) {
      rpcMethod = 'browser.profileImportSitesFromBrowser'
    }
    const cookieApproval = prepareSidecarAgentCookieApproval({
      method,
      original,
      params,
      capabilities: this.sidecarCapabilities,
      tabs: this.tabs,
      worktreeId
    })
    let targetPage = cookieApproval.targetPage
    ;({ rpcMethod, targetPage } = routing.resolveSidecarRequestTarget({
      method,
      rpcMethod,
      params,
      tabs: this.tabs,
      worktreeId,
      requestedPageId,
      requestedIndex,
      initialTargetPage: targetPage
    }))

    let result: unknown
    try {
      result = await this.request(
        metadata,
        rpcMethod,
        params,
        method === 'browserWait'
          ? browserWaitRequestTimeoutMs(params.timeout)
          : cookieApproval.timeoutMs
      )
    } catch (error) {
      if (
        targetPage &&
        error instanceof BrowserError &&
        (error.code === 'browser_tab_not_found' || error.code === 'browser_tab_closed')
      ) {
        this.retirePage(host, targetPage)
      }
      // The sidecar named its own page id, which the caller's --page can't use.
      throw routing.rewriteSidecarExpectUrlError(error, (v) => this.tabs.rewriteResult(v))
    }
    if (method === 'browserTabList') {
      const listed = schemas.SidecarBrowserTabListResult.parse(result)
      const tabs = this.tabs.reconcileTabs(listed.tabs, worktreeId, {
        onRemoved: (removed) => this.retirePage(host, removed),
        onChangedWorktree: (id) =>
          this.canStream() && host.notifyHeadlessBrowserSessionTabsChanged?.(id)
      })
      return { ...listed, tabs }
    }
    if (method === 'browserTabSwitch') {
      const switched = schemas.SidecarBrowserPageResult.parse(result)
      const page = this.tabs.pageForSidecar(switched.browserPageId)
      if (page) {
        this.tabs.setActive(page)
        if (page.worktreeId && this.canStream()) {
          const focus = typeof original.focus === 'boolean' ? original.focus : undefined
          await sessionTabs.publishSidecarSwitchedTab(
            host,
            page.worktreeId,
            page.publicPageId,
            focus
          )
        }
      }
      return {
        ...switched,
        ...(requestedIndex !== undefined ? { switched: requestedIndex } : {}),
        browserPageId: this.tabs.publicPageId(switched.browserPageId)
      }
    }
    if (method === 'browserTabClose') {
      const closed = schemas.SidecarBrowserCloseResult.parse(result)
      if (closed.closed && targetPage) {
        this.retirePage(host, targetPage)
      } else if (closed.closed) {
        // Implicit global closes do not identify a registry entry; reconcile to retire whichever page closed.
        await this.invoke(host, 'browserTabList', [{}]).catch(() => {})
      }
      return closed
    }
    if (method === 'browserTabProfileClone') {
      const cloned = schemas.SidecarBrowserPageResult.parse(result)
      const page = this.tabs.register(cloned.browserPageId, undefined, targetPage?.worktreeId, {
        ...(targetPage ? { url: targetPage.url, title: targetPage.title } : {}),
        profileId:
          typeof original.profileId === 'string' ? original.profileId : targetPage?.profileId
      })
      if (page.worktreeId && this.canStream()) {
        host.notifyHeadlessBrowserSessionTabsChanged?.(page.worktreeId)
      }
      return this.tabs.rewriteResult(result)
    }
    const rewritten = this.tabs.rewriteResult(result)
    sessionTabs.syncSidecarTabMetadata(host, this.tabs, targetPage, rewritten, this.canStream())
    return rewritten
  }
}
