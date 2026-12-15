import { z } from 'zod'
import { BrowserError } from '../../../browser/browser-error'
import { prepareSidecarAgentCookieApproval } from './electron-sidecar-cookie-approval'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import type { RuntimeBrowserCommands } from '../../../runtime/browser/commands/browser-commands'
import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
<<<<<<< HEAD:src/main/topod/browser-providers/electron/electron-serve-browser-process.ts
import { readRuntimeMetadata } from '../../../runtime/rpc/server/runtime-metadata'
import { spawnProcess } from '@topo/process-host'
import { isProcessAlive } from '../../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { BROWSER_SIDECAR_OWNER_ENV } from '../../../../shared/browser/runtime/browser-sidecar-lifetime'
import { electronIsolatedProfileSwitches } from '../../../../shared/app-lifecycle/launch/electron-isolated-profile-switches'
import { headlessServeOzonePlatformSwitches } from '../../../../shared/app-lifecycle/launch/headless-serve-ozone-platform'
import { sendTopodSidecarRequest } from '../topod-sidecar-runtime-client'
=======
import { BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { spawnProcess } from '@orca/process-host'
import { isProcessAlive } from '../../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { sendOrcadSidecarRequest } from '../orcad-sidecar-runtime-client'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/orcad/browser-providers/electron/electron-serve-browser-process.ts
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
  ElectronSidecarTabSchema,
  type ElectronSidecarPage
} from './electron-sidecar-tab-registry'
import {
  invokeElectronSidecarScreencast,
  projectSidecarSessionTabs,
  publishSidecarCreatedTab,
  publishSidecarSwitchedTab,
  retireSidecarPages,
  SIDECAR_CREATE_STRIPPED_KEYS,
  syncSidecarTabMetadata
} from './electron-sidecar-session-tabs'
import {
  assertSidecarExpectUrlSupported,
  electronSidecarRuntimeMethodName,
  rewriteSidecarExpectUrlError,
  TARGETLESS_BROWSER_METHODS
} from './electron-sidecar-method-routing'

type SidecarRequest = (method: string, params: unknown) => Promise<unknown>
const BrowserPageResult = z.object({ browserPageId: z.string() }).passthrough()
const BrowserCloseResult = z.object({ closed: z.boolean() }).passthrough()
const BrowserTabListResult = z.object({ tabs: z.array(ElectronSidecarTabSchema) }).passthrough()

export class ElectronServeBrowserProcess {
  private child: ReturnType<typeof spawnProcess> | null = null
  private metadata: RuntimeMetadata | null = null
  private readonly tabs = new ElectronSidecarTabRegistry()
  private readonly hosts = new Set<RuntimeBrowserCommandHost>()
  private sidecarCapabilities: readonly string[] = []
  private sidecarProfile: ElectronSidecarProfile | null = null
  private readonly request = sendTopodSidecarRequest

  constructor(
    private readonly executablePath: string,
    private readonly topodUserDataPath: string
  ) {}

  async start(signal?: AbortSignal): Promise<void> {
    this.sidecarCapabilities = []
    signal?.throwIfAborted()
    await launchOnElectronSidecarProfile(
      this.topodUserDataPath,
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
<<<<<<< HEAD:src/main/topod/browser-providers/electron/electron-serve-browser-process.ts
    this.child = child
    let spawnError: unknown = null
    // Bundle swaps can race restart; report ENOENT as start failure without crashing topod.
    child.on('error', (error) => {
      spawnError = error
    })
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('error', () => undefined)
      stream?.resume()
    }
    const deadline = Date.now() + START_TIMEOUT_MS
    let lastError: unknown = null
    while (Date.now() < deadline) {
      signal?.throwIfAborted()
      const metadata = readRuntimeMetadata(userDataPath)
      if (metadata) {
        try {
          const status = RuntimeStatusResult.parse(
            await this.request(metadata, 'status.get', undefined, 5_000)
          )
          signal?.throwIfAborted()
          if (status.capabilities?.includes('browser.headless.v1')) {
            this.sidecarCapabilities = status.capabilities
            this.metadata = metadata
            return
          }
          lastError = new Error('Installed Electron app omitted browser.headless.v1.')
        } catch (error) {
          lastError = error
        }
      }
      if (spawnError) {
        lastError = spawnError
        break
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        break
      }
      await delay(100, undefined, { signal })
    }
    throw new Error(
      `Installed Electron browser provider did not become ready: ${
        lastError instanceof Error ? lastError.message : 'no runtime metadata'
      }`
    )
=======
    this.sidecarCapabilities = launched.capabilities
    this.metadata = launched.metadata
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/orcad/browser-providers/electron/electron-serve-browser-process.ts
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
  sessionTabsForWorktree(worktreeId: string): RuntimeMobileSessionBrowserTab[] {
    return this.canStream() ? projectSidecarSessionTabs(this.tabs, worktreeId) : []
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
        console.warn('[topod] Electron browser sidecar data was not removed:', error)
      )
    }
  }

  private async invoke(
    host: RuntimeBrowserCommandHost,
    method: string,
    args: unknown[]
  ): Promise<unknown> {
<<<<<<< HEAD:src/main/topod/browser-providers/electron/electron-serve-browser-process.ts
    if (method === 'browserScreencast') {
      throw new BrowserError(
        'browser_screencast_unavailable',
        'The topod Electron provider does not proxy screencast.'
      )
    }
=======
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/orcad/browser-providers/electron/electron-serve-browser-process.ts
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
    const params: Record<string, unknown> = { ...original, worktree: undefined }
    const requestedPageId = typeof original.page === 'string' ? original.page : undefined
    const requestedIndex = typeof original.index === 'number' ? original.index : undefined
    let targetPage: ElectronSidecarPage | undefined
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
    targetPage = cookieApproval.targetPage
    if (method === 'browserTabCreate') {
      if (requestedPageId) {
        const existing = this.tabs.find(requestedPageId)
        if (existing) {
          this.tabs.require(requestedPageId, worktreeId)
          return { browserPageId: requestedPageId }
        }
        // Sidecars mint their own IDs; adopt the caller’s provisional ID after creation.
        delete params.page
      }
      // Sidecar has no layout or paired desktops; open directly as an offscreen server page.
      params.placement = { kind: 'server' }
      SIDECAR_CREATE_STRIPPED_KEYS.forEach((key) => delete params[key])
    }

    if (method === 'browserTabCurrent' && worktreeId) {
      targetPage = this.tabs.active(worktreeId)
      rpcMethod = 'browser.tabShow'
      params.page = targetPage.sidecarPageId
    } else if (method === 'browserTabSwitch' || method === 'browserTabClose') {
      targetPage = requestedPageId
        ? this.tabs.require(requestedPageId, worktreeId)
        : requestedIndex !== undefined
          ? this.tabs.pageAt(worktreeId, requestedIndex)
          : worktreeId
            ? this.tabs.active(worktreeId)
            : undefined
      if (targetPage) {
        params.page = targetPage.sidecarPageId
        delete params.index
      }
    } else if (requestedPageId && method !== 'browserTabCreate') {
      targetPage = this.tabs.require(requestedPageId, worktreeId)
      params.page = targetPage.sidecarPageId
    } else if (worktreeId && !TARGETLESS_BROWSER_METHODS[method]) {
      targetPage = this.tabs.active(worktreeId)
      params.page = targetPage.sidecarPageId
    }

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
      throw rewriteSidecarExpectUrlError(error, (v) => this.tabs.rewriteResult(v))
    }
    if (method === 'browserTabCreate') {
      const created = BrowserPageResult.parse(result)
      const page = this.tabs.register(created.browserPageId, requestedPageId, worktreeId, {
        ...(typeof original.url === 'string' ? { url: original.url } : {}),
        ...(typeof original.profileId === 'string' ? { profileId: original.profileId } : {})
      })
      if (worktreeId && this.canStream()) {
        await publishSidecarCreatedTab(host, worktreeId, page.publicPageId, original, args[1])
      }
      return { ...created, browserPageId: page.publicPageId }
    }
    if (method === 'browserTabList') {
      const listed = BrowserTabListResult.parse(result)
      const tabs = this.tabs.reconcileTabs(listed.tabs, worktreeId, {
        onRemoved: (removed) => this.retirePage(host, removed),
        onChangedWorktree: (id) =>
          this.canStream() && host.notifyHeadlessBrowserSessionTabsChanged?.(id)
      })
      return { ...listed, tabs }
    }
    if (method === 'browserTabSwitch') {
      const switched = BrowserPageResult.parse(result)
      const page = this.tabs.pageForSidecar(switched.browserPageId)
      if (page) {
        this.tabs.setActive(page)
        if (page.worktreeId && this.canStream()) {
          const focus = typeof original.focus === 'boolean' ? original.focus : undefined
          await publishSidecarSwitchedTab(host, page.worktreeId, page.publicPageId, focus)
        }
      }
      return {
        ...switched,
        ...(requestedIndex !== undefined ? { switched: requestedIndex } : {}),
        browserPageId: this.tabs.publicPageId(switched.browserPageId)
      }
    }
    if (method === 'browserTabClose') {
      const closed = BrowserCloseResult.parse(result)
      if (closed.closed && targetPage) {
        this.retirePage(host, targetPage)
      } else if (closed.closed) {
        // Implicit global closes do not identify a registry entry; reconcile to retire whichever page closed.
        await this.invoke(host, 'browserTabList', [{}]).catch(() => {})
      }
      return closed
    }
    if (method === 'browserTabProfileClone') {
      const cloned = BrowserPageResult.parse(result)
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
