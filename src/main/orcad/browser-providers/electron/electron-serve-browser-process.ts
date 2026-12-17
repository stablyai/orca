import { BrowserError } from '../../../browser/browser-error'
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
import {
  launchOnElectronSidecarProfile,
  stopAnsweringElectronSidecar,
  stopElectronSidecar,
  type ElectronSidecarProfile
} from './electron-sidecar-profile'
import {
  ElectronSidecarTabRegistry,
  type ElectronSidecarPage
} from './electron-sidecar-tab-registry'
import {
  SidecarBrowserCloseResult,
  SidecarBrowserPageResult,
  SidecarBrowserTabListResult
} from './electron-sidecar-tab-schemas'
import {
  createSidecarSessionTabsReader,
  invokeElectronSidecarScreencast,
  projectSidecarSessionTabs,
  publishSidecarSwitchedTab,
  retireSidecarPages,
  syncSidecarTabMetadata
} from './electron-sidecar-session-tabs'
import {
  createElectronSidecarTab,
  prepareSidecarCreateParams,
  closeSavedTabWithoutSidecarPage
} from './electron-sidecar-tab-create'
import {
  assertSidecarExpectUrlSupported,
  buildSidecarRequestParams,
  electronSidecarRuntimeMethodName,
  recordSidecarSwitchedTab,
  resolveSidecarRequestTarget,
  rewriteSidecarExpectUrlError
} from './electron-sidecar-method-routing'
import { ElectronSidecarDefaultProfileCache } from './electron-sidecar-default-profile'

type SidecarRequest = (method: string, params: unknown) => Promise<unknown>
const EMPTY_SIDECAR_SESSION_TABS: readonly RuntimeMobileSessionBrowserTab[] = Object.freeze([])

export class ElectronServeBrowserProcess {
  private child: ReturnType<typeof spawnProcess> | null = null
  private metadata: RuntimeMetadata | null = null
  private readonly tabs = new ElectronSidecarTabRegistry()
  private readonly hosts = new Set<RuntimeBrowserCommandHost>()
  private sidecarCapabilities: readonly string[] = []
  private sidecarProfile: ElectronSidecarProfile | null = null
  private readonly defaultProfileCache = new ElectronSidecarDefaultProfileCache()
  private readonly request = sendOrcadSidecarRequest

  constructor(
    private readonly executablePath: string,
    private readonly orcadUserDataPath: string
  ) {}

  async start(signal?: AbortSignal): Promise<void> {
    this.sidecarCapabilities = []
    this.defaultProfileCache.reset()
    signal?.throwIfAborted()
    await launchOnElectronSidecarProfile(
      this.orcadUserDataPath,
      (profile) => this.launch(profile, signal),
      // Retry only an app that exited on its own, after this attempt is cleaned up.
      async () => (this.pid() === null && !signal?.aborted ? this.stop().then(() => true) : false)
    )
  }

  private async launch(profile: ElectronSidecarProfile, signal?: AbortSignal): Promise<void> {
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

  isAvailable = (): boolean => this.metadata !== null && isProcessAlive(this.metadata.pid)

  /** Cached host default profile on the Electron sidecar; queries once lazily when unset. */
  getEngineDefaultProfileId = (): Promise<string | null> =>
    this.defaultProfileCache.resolve(this.metadata, this.isAvailable(), this.request)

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
      ? projectSidecarSessionTabs(this.tabs, worktreeId)
      : EMPTY_SIDECAR_SESSION_TABS
  }

  /** Single-probe reader for a synchronous multi-workspace pass (never hold across awaits). */
  createSessionTabsReader(): (worktreeId: string) => readonly RuntimeMobileSessionBrowserTab[] {
    return createSidecarSessionTabsReader(this.tabs, () => this.canStream())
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
    this.defaultProfileCache.reset()
    this.tabs.clear()
    retireSidecarPages(this.hosts, retiredPages)
    if (childPid !== null) {
      await stopElectronSidecar(metadata?.pid ?? childPid)
    } else if (metadata) {
      // The child is gone, so its pids may be recycled; signal only a sidecar that still answers.
      await stopAnsweringElectronSidecar(metadata)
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
      return invokeElectronSidecarScreencast({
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
    assertSidecarExpectUrlSupported(method, original, this.sidecarCapabilities)
    const worktreeId =
      typeof original.worktree === 'string'
        ? (await host.resolveBrowserWorkspace(original.worktree)).id
        : undefined
    const params = buildSidecarRequestParams(original)
    const requestedPageId = typeof original.page === 'string' ? original.page : undefined
    const requestedIndex = typeof original.index === 'number' ? original.index : undefined
    let rpcMethod = electronSidecarRuntimeMethodName(method)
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
    // A create of a page the sidecar runs, or a close of a saved tab whose page is gone, needs no sidecar call.
    const answered =
      method === 'browserTabCreate'
        ? prepareSidecarCreateParams(params, this.tabs, requestedPageId, worktreeId)
        : method === 'browserTabClose' && requestedPageId
          ? closeSavedTabWithoutSidecarPage(host, this.tabs, worktreeId, requestedPageId)
          : null
    if (answered) {
      return answered
    }
    ;({ rpcMethod, targetPage } = resolveSidecarRequestTarget({
      method,
      rpcMethod,
      params,
      tabs: this.tabs,
      worktreeId,
      requestedPageId,
      requestedIndex,
      initialTargetPage: targetPage
    }))

    let createdProfileId = typeof original.profileId === 'string' ? original.profileId : undefined
    if (method === 'browserTabCreate' && !createdProfileId) {
      createdProfileId = (await this.getEngineDefaultProfileId()) ?? undefined
      params.profileId = createdProfileId ?? 'default'
    }
    const profileEpoch = this.defaultProfileCache.captureEpoch(method)
    const send = async (): Promise<unknown> => {
      try {
        const res = await this.request(
          metadata,
          rpcMethod,
          params,
          method === 'browserWait'
            ? browserWaitRequestTimeoutMs(params.timeout)
            : cookieApproval.timeoutMs
        )
        this.defaultProfileCache.recordRpcResult(method, res, profileEpoch)
        return res
      } catch (error) {
        this.defaultProfileCache.recordRpcError(method, profileEpoch)
        if (
          targetPage &&
          error instanceof BrowserError &&
          (error.code === 'browser_tab_not_found' || error.code === 'browser_tab_closed')
        ) {
          this.retirePage(host, targetPage)
        }
        // The sidecar named its own page id, which the caller's --page can't use.
        throw rewriteSidecarExpectUrlError(error, (v) => this.tabs.rewriteResult(v))
      }
    }
    if (method === 'browserTabCreate') {
      const createOriginal = createdProfileId ? { ...original, profileId: createdProfileId } : original
      return createElectronSidecarTab({
        host,
        tabs: this.tabs,
        worktreeId,
        requestedPageId,
        original: createOriginal,
        rawCaller: args[1],
        canStream: this.canStream(),
        send,
        closeOnSidecar: (sidecarPageId) =>
          this.request(metadata, 'browser.tabClose', { page: sidecarPageId })
      })
    }
    const result = await send()
    if (method === 'browserTabList') {
      const listed = SidecarBrowserTabListResult.parse(result)
      const tabs = this.tabs.reconcileTabs(listed.tabs, worktreeId, {
        onRemoved: (removed) => this.retirePage(host, removed),
        onChangedWorktree: (id) =>
          this.canStream() && host.notifyHeadlessBrowserSessionTabsChanged?.(id)
      })
      return { ...listed, tabs }
    }
    if (method === 'browserTabSwitch') {
      return recordSidecarSwitchedTab(
        host,
        this.tabs,
        SidecarBrowserPageResult.parse(result),
        requestedIndex,
        typeof original.focus === 'boolean' ? original.focus : undefined,
        this.canStream()
      )
    }
    if (method === 'browserTabClose') {
      const closed = SidecarBrowserCloseResult.parse(result)
      if (closed.closed && targetPage) {
        this.retirePage(host, targetPage)
      } else if (closed.closed) {
        // Implicit global closes do not identify a registry entry; reconcile to retire whichever page closed.
        await this.invoke(host, 'browserTabList', [{}]).catch(() => {})
      }
      return closed
    }
    if (method === 'browserTabProfileClone') {
      const cloned = SidecarBrowserPageResult.parse(result)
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
    syncSidecarTabMetadata(host, this.tabs, targetPage, rewritten, this.canStream())
    return rewritten
  }
}
