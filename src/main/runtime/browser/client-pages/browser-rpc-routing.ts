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
import type { RuntimeBrowserClientPageReleaseHost } from './runtime-browser-client-page-release'
import {
  type ClientHostedBrowserRpcRoute,
  routeRuntimeBrowserClientAutomation
} from './runtime-browser-client-automation'
import { getRuntimeBrowserPageRegistry } from './runtime-browser-page-registry'
import { getBrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry-instance'
import { getBrowserHostRequestRegistry } from '../../browser-host/leases/browser-host-request-registry'
import {
  routeDesktopBrowserBridgeRpc,
  type DesktopBrowserBridgeRoute
} from '../../desktop-browser-bridge/desktop-browser-bridge-route'
import {
  getDesktopBrowserBridgeRegistry,
  isDesktopBrowserBridgeHostEnabled,
  peekDesktopBrowserBridgeRegistry
} from '../../desktop-browser-bridge/desktop-browser-bridge-registry'
import { runtimeBrowserCommandsFactoryIsAvailable } from '../installation/runtime-browser-commands-factory'
import { canPlacePairedPage } from './browser-client-page-opening'
import { resolveRemoteCliBrowserScopeSelector } from '../../desktop-browser-bridge/remote-cli-browser-scope'
import type { RpcContext } from '../../rpc/core'
import { resolveBrowserPageReference, type BrowserPageAliasHost } from '../tabs/browser-page-alias'

/** The runtime as the browser page, lease and bridge registries know it: they are kept per runtime. */
type BrowserRegistryOwner = RuntimeKey & {
  getRuntimeId(): string
} & RuntimeBrowserClientPageReleaseHost

export type BrowserRpcRoutingHost = {
  readonly registryOwner: BrowserRegistryOwner
  readonly pageAliases: BrowserPageAliasHost
  resolveWorkspace(selector: string): Promise<ResolvedWorktree>
  resolveExecutionHost(
    worktree: ResolvedWorktree
  ): BrowserNetworkExecutionHost | Promise<BrowserNetworkExecutionHost>
  /** A window's webviews or the offscreen backend can show a page on this host. */
  showsPagesHere(): boolean
}

/** Where a browser RPC runs: this host, the paired client that holds the page, or a desktop's bridge. */
export class BrowserRpcRouting {
  constructor(private readonly host: BrowserRpcRoutingHost) {}

  async actOnPageInitialization(
    params: z.infer<typeof BrowserPageInitializationActionParams>
  ): Promise<void> {
    const pages = getRuntimeBrowserPageRegistry(this.host.registryOwner)
    const authority = getBrowserHostLeaseRegistry(this.host.registryOwner)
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
      notifyPageList: (page) => this.host.registryOwner.notifyBrowserPageList(page)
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
    const resolved = await resolveBrowserPageReference(
      this.host.pageAliases,
      page,
      worktreeSelector
    )
    return resolved ?? page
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
      pages: getRuntimeBrowserPageRegistry(this.host.registryOwner),
      leases: getBrowserHostLeaseRegistry(this.host.registryOwner),
      hasLocalBrowser: () =>
        this.host.showsPagesHere() ||
        runtimeBrowserCommandsFactoryIsAvailable() ||
        (isDesktopBrowserBridgeHostEnabled() &&
          Boolean(peekDesktopBrowserBridgeRegistry(this.host.registryOwner)?.hasAttachment())),
      canPlacePairedPage: () =>
        canPlacePairedPage({
          getBrowserHostLeaseRegistry: () => getBrowserHostLeaseRegistry(this.host.registryOwner),
          getBrowserHostRequestRegistry: () =>
            getBrowserHostRequestRegistry(this.host.registryOwner)
        }),
      resolveExecutionHostKey: (id) => this.executionHostKeyOf(id),
      notifyPageList: (page) => this.host.registryOwner.notifyBrowserPageList(page),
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
      registry: getDesktopBrowserBridgeRegistry(this.host.registryOwner),
      // This runtime lists/retires desktop-hosted pages even while their desktop is gone, so those commands need no bridge.
      localBrowserAvailable: () =>
        runtimeBrowserCommandsFactoryIsAvailable() ||
        getRuntimeBrowserPageRegistry(this.host.registryOwner).everyPage().length > 0 ||
        canPlacePairedPage({
          getBrowserHostLeaseRegistry: () => getBrowserHostLeaseRegistry(this.host.registryOwner),
          getBrowserHostRequestRegistry: () =>
            getBrowserHostRequestRegistry(this.host.registryOwner)
        }),
      resolveWorkspace: (selector) => this.host.resolveWorkspace(selector)
    })
  }
}
