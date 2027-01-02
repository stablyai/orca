import type { RuntimeKey } from '../../construction/runtime-key'
import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import {
  actOnRuntimeBrowserInitialization,
  captureRuntimeBrowserInitializationAction
} from './runtime-browser-page-initialization-action'
import type { BrowserPageInitializationActionParams } from '#shared/browser/client-hosting/browser-page-initialization-action'
import type { z } from 'zod'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { BrowserExecutionHostKeyResolution } from './runtime-browser-client-page-adoption'
import {
  browserNetworkExecutionHostKey,
  type BrowserNetworkExecutionHost
} from '#shared/browser/client-hosting/browser-network-execution-host'
import type { ClientPageList } from './runtime-browser-client-page'
import {
  type ClientHostedBrowserRpcRoute,
  routeRuntimeBrowserClientAutomation
} from './runtime-browser-client-automation'
import type { RuntimeBrowserPageRegistry } from './runtime-browser-page-registry'
import type { BrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry'
import { getBrowserHostRequestRegistry } from '../../browser-host/leases/browser-host-request-registry'
import {
  routeDesktopBrowserBridgeRpc,
  type DesktopBrowserBridgeRoute
} from '../../desktop-browser-bridge/desktop-browser-bridge-route'
import {
  isDesktopBrowserBridgeHostEnabled,
  peekDesktopBrowserBridgeRegistry,
  type DesktopBrowserBridgeRegistry
} from '../../desktop-browser-bridge/desktop-browser-bridge-registry'
import { runtimeBrowserCommandsFactoryIsAvailable } from '../installation/runtime-browser-commands-factory'
import { canPlacePairedPage } from './browser-client-page-opening'
import { resolveRemoteCliBrowserScopeSelector } from '../../desktop-browser-bridge/remote-cli-browser-scope'
import type { RpcContext } from '../../rpc/core'
import {
  resolveBrowserPageAlias,
  resolveBrowserPageReference,
  type BrowserPageAliasHost
} from '../tabs/browser-page-alias'

type BrowserRpcRoutingHost = {
  readonly key: RuntimeKey
  readonly pages: RuntimeBrowserPageRegistry
  readonly leases: BrowserHostLeaseRegistry
  readonly pageAliases: BrowserPageAliasHost
  resolveWorkspace(selector: string): Promise<ResolvedWorktree>
  resolveExecutionHost(
    worktree: ResolvedWorktree
  ): BrowserNetworkExecutionHost | Promise<BrowserNetworkExecutionHost>
  notifyPageList(page: ClientPageList): void
  getDesktopBridge(): DesktopBrowserBridgeRegistry
  /** A window's webviews or the offscreen backend can show a page on this host. */
  showsPagesHere(): boolean
}

/** Where a browser RPC runs: this host, the paired client that holds the page, or a desktop's bridge. */
export class BrowserRpcRouting {
  constructor(private readonly host: BrowserRpcRoutingHost) {}

  async actOnPageInitialization(
    params: z.infer<typeof BrowserPageInitializationActionParams>
  ): Promise<void> {
    const { pages, leases: authority } = this.host
    const current = captureRuntimeBrowserInitializationAction(
      pages,
      authority,
      params.page,
      params.expectedPlacement
    )
    const workspace = await this.host.resolveWorkspace(params.worktree)
    const page = current()
    if (toWireWorkspaceId(page.workspaceId) !== workspace.id) {
      throw new Error('browser_page_workspace_mismatch')
    }
    const completion = actOnRuntimeBrowserInitialization({
      pages,
      authority,
      page,
      action: params.action,
      explicitUrl: true,
      resolveExecutionHostKey: (id) => this.executionHostKeyOf(id),
      notifyPageList: (page) => this.host.notifyPageList(page)
    })
    // This UI action acknowledges accepted intent; the command owns load completion.
    void completion.catch(() => {})
  }

  /** Resolve the current host key; native/WSL runtime ids and SSH provider epochs expire on restart. Missing workspaces are gone; reconnect/repair is temporary and never authorizes page retirement. */
  async executionHostKeyOf(workspaceId: string): Promise<BrowserExecutionHostKeyResolution> {
    let worktree: ResolvedWorktree
    try {
      worktree = await this.host.resolveWorkspace(`id:${workspaceId}`)
    } catch {
      return { status: 'workspace-gone' }
    }
    try {
      return {
        status: 'resolved',
        executionHostKey: browserNetworkExecutionHostKey(
          await this.host.resolveExecutionHost(worktree)
        )
      }
    } catch {
      return { status: 'unavailable' }
    }
  }

  /** Map a copied workspace tab id (or browser workspace id) to its `browserPageId`, matching browser command resolution. */
  async resolvePageReference(page: string, worktreeSelector?: string): Promise<string> {
    if (this.host.pages.getPage(page)) {
      return page
    }
    if (worktreeSelector) {
      const resolved = await resolveBrowserPageReference(
        this.host.pageAliases,
        page,
        worktreeSelector
      )
      return resolved ?? page
    }
    const clientPages = this.host.pages.pagesOf()
    if (clientPages.length === 0) {
      return page
    }
    if (
      this.host.pageAliases.getAgentBrowserBridge()?.getRegisteredPageWebContentsId(page) !==
      undefined
    ) {
      return page
    }
    const workspaces = new Set(clientPages.map((clientPage) => clientPage.workspaceId))
    for (const worktreeId of workspaces) {
      const resolved = resolveBrowserPageAlias(this.host.pageAliases, page, worktreeId)
      if (resolved && resolved !== page && this.host.pages.getPage(resolved)) {
        return resolved
      }
    }
    return page
  }

  async workspaceIdOf(selector: string): Promise<string> {
    return (await this.host.resolveWorkspace(selector)).id
  }

  routeToClientPages(
    method: string,
    params: unknown,
    caller: RpcContext['caller']
  ): Promise<ClientHostedBrowserRpcRoute> {
    return routeRuntimeBrowserClientAutomation({
      method,
      params,
      caller,
      pages: this.host.pages,
      leases: this.host.leases,
      hasLocalBrowser: () =>
        this.host.showsPagesHere() ||
        runtimeBrowserCommandsFactoryIsAvailable() ||
        (isDesktopBrowserBridgeHostEnabled() &&
          Boolean(peekDesktopBrowserBridgeRegistry(this.host.key)?.hasAttachment())),
      canPlacePairedPage: () =>
        canPlacePairedPage({
          getBrowserHostLeaseRegistry: () => this.host.leases,
          getBrowserHostRequestRegistry: () => getBrowserHostRequestRegistry(this.host.key)
        }),
      resolveExecutionHostKey: (id) => this.executionHostKeyOf(id),
      notifyPageList: (page) => this.host.notifyPageList(page),
      resolveWorkspace: (selector) =>
        resolveRemoteCliBrowserScopeSelector(selector) ?? this.host.resolveWorkspace(selector),
      resolvePageAlias: (page, worktree) => this.resolvePageReference(page, worktree)
    })
  }

  /** On orcad, sends this host's CLI browser commands to the requesting desktop that opted in to serve them. */
  routeToDesktopBridge(
    method: string,
    params: unknown,
    context: Pick<RpcContext, 'caller' | 'signal' | 'orchestrationCompatibilityEvidence'>
  ): Promise<DesktopBrowserBridgeRoute> {
    return routeDesktopBrowserBridgeRpc({
      method,
      params,
      caller: context.caller,
      requester: context.orchestrationCompatibilityEvidence,
      signal: context.signal,
      hostEnabled: isDesktopBrowserBridgeHostEnabled(),
      registry: this.host.getDesktopBridge(),
      // This runtime lists/retires desktop-hosted pages even while their desktop is gone, so those commands need no bridge.
      localBrowserAvailable: () =>
        runtimeBrowserCommandsFactoryIsAvailable() ||
        this.host.pages.everyPage().length > 0 ||
        canPlacePairedPage({
          getBrowserHostLeaseRegistry: () => this.host.leases,
          getBrowserHostRequestRegistry: () => getBrowserHostRequestRegistry(this.host.key)
        }),
      resolveWorkspace: (selector) => this.host.resolveWorkspace(selector)
    })
  }
}
