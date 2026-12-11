import { BrowserClientProfileMetadata } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import {
  deriveBrowserRoutePartition,
  type DerivedBrowserRoutePartition
} from '../partitions/browser-route-identity'
import {
  persistBrowserRouteSessionBinding,
  resolveBrowserRouteSessionPartitionAfterRetirement
} from './browser-route-session-partition-binding'
import type {
  BrowserRoutePageAuthority,
  BrowserRoutePageOwnerIdentity
} from '../guest-authority/browser-route-page-authority'
import {
  assertBrowserRoutePreparedPageOwner,
  BrowserRoutePreparedPageLedger
} from './browser-route-prepared-page-ledger'
import {
  BrowserRouteRendererPrepareFenceRegistry,
  type BrowserRouteRendererPrepareFence
} from './browser-route-renderer-prepare-fence'
import {
  assertBrowserRouteProxyEndpoint,
  clearBrowserRouteSessionProxyCaTrust,
  prepareBrowserRouteSessionPolicy,
  reapplyBrowserRouteSessionsProxyCaTrust,
  sameBrowserRouteProxyEndpoint,
  type BrowserRouteElectronSession
} from './browser-route-session-policy'
import type { BrowserRouteSessionRegistryDependencies } from './browser-route-session-registry-contract'
import {
  getBrowserRoutePreparedPageAuthority,
  rekeyBrowserRouteSessionPage
} from './browser-route-session-rekey'
import { retireBrowserRouteSessionRendererPages } from './browser-route-session-renderer-retirement'
import { retireBrowserRouteSessionPage } from './browser-route-session-retirement'
import type {
  BrowserRoutePreparePageInput,
  BrowserRouteSessionHandle,
  BrowserRouteSessionRekey,
  PendingBrowserRoutePartition as PendingPartition,
  PreparedBrowserRoutePartition as PreparedPartition
} from './browser-route-session-state'

const DEFAULT_MAX_LIVE_PARTITIONS = 64
const DEFAULT_MAX_PAGES_PER_PARTITION = 64
export class BrowserRouteSessionRegistry {
  private readonly derivePartition: NonNullable<
    BrowserRouteSessionRegistryDependencies['derivePartition']
  >
  private readonly maxLivePartitions: number
  private readonly maxPagesPerPartition: number
  private readonly live = new Map<string, PreparedPartition>()
  private readonly pending = new Map<string, PendingPartition>()
  private readonly partitionBySession = new WeakMap<BrowserRouteElectronSession, string>()
  private readonly rendererPrepareFences = new BrowserRouteRendererPrepareFenceRegistry()

  constructor(private readonly dependencies: BrowserRouteSessionRegistryDependencies) {
    this.derivePartition = dependencies.derivePartition ?? deriveBrowserRoutePartition
    this.maxLivePartitions = dependencies.maxLivePartitions ?? DEFAULT_MAX_LIVE_PARTITIONS
    this.maxPagesPerPartition = dependencies.maxPagesPerPartition ?? DEFAULT_MAX_PAGES_PER_PARTITION
  }

  /** Include preparing partitions so eviction cannot race admission. */
  isPartitionRetained(partition: string): boolean {
    return this.live.has(partition) || this.pending.has(partition)
  }

  isAllowedPartition(partition: string): boolean {
    return this.live.get(partition)?.pages.hasActivePages() ?? false
  }

  getPartitionForSession(session: BrowserRouteElectronSession): string | null {
    return this.partitionBySession.get(session) ?? null
  }

  /** The browser profile id the server named for a live route session. */
  getBrowserProfileIdForSession(session: BrowserRouteElectronSession): string | null {
    return this.live.get(this.partitionBySession.get(session) ?? '')?.browserProfileId ?? null
  }

  getPreparedPageAuthority(input: BrowserRoutePageOwnerIdentity): symbol | null {
    return getBrowserRoutePreparedPageAuthority(this.live, input)
  }

  rekeyPreparedPage(
    previous: BrowserRoutePageAuthority,
    next: BrowserRoutePageOwnerIdentity
  ): BrowserRouteSessionRekey | null {
    return rekeyBrowserRouteSessionPage(this.live, previous, next, (p) =>
      this.retirePreparedPage(p)
    )
  }

  retirePreparedPage(input: BrowserRoutePageAuthority): boolean {
    return retireBrowserRouteSessionPage(this.live, input, (state, page) =>
      this.settlePageRetirement(state, page)
    )
  }

  retirePreparedPagesOwnedByRenderer(rendererWebContentsId: number): number {
    return retireBrowserRouteSessionRendererPages({
      rendererWebContentsId,
      rendererPrepareFences: this.rendererPrepareFences,
      live: this.live,
      settle: (state, page) => this.settlePageRetirement(state, page)
    })
  }

  reapplyProxyCaTrust(settings: NetworkProxySettings): Promise<void> {
    return reapplyBrowserRouteSessionsProxyCaTrust(this.live.values(), settings)
  }

  async preparePage(input: BrowserRoutePreparePageInput): Promise<BrowserRouteSessionHandle> {
    assertBrowserRouteProxyEndpoint(input.proxyEndpoint)
    assertBrowserRoutePreparedPageOwner(
      input.browserPageId,
      input.pageHostGeneration,
      input.rendererWebContentsId
    )
    const rendererFence = this.rendererPrepareFences.begin(input.rendererWebContentsId)
    try {
      const handle = await this.preparePageForCurrentRenderer(input, rendererFence)
      rendererFence.assertCurrent()
      return handle
    } finally {
      rendererFence.release()
    }
  }

  private async preparePageForCurrentRenderer(
    input: BrowserRoutePreparePageInput,
    rendererFence: BrowserRouteRendererPrepareFence
  ): Promise<BrowserRouteSessionHandle> {
    const metadata = input.profileMetadata
      ? BrowserClientProfileMetadata.parse(input.profileMetadata)
      : undefined
    if (metadata && metadata.id !== input.identity.browserProfileId) {
      throw new Error('browser_route_partition_profile_unavailable')
    }
    const derived = await resolveBrowserRouteSessionPartitionAfterRetirement(
      this.dependencies,
      input,
      this.derivePartition,
      () => rendererFence.assertCurrent(),
      metadata
    )
    let state = this.live.get(derived.partition)
    if (state) {
      this.assertReusable(state, derived, input)
      rendererFence.assertCurrent()
      return this.linkPage(
        state,
        input.browserPageId,
        input.pageHostGeneration,
        input.rendererWebContentsId
      )
    }

    const pending = this.pending.get(derived.partition)
    if (pending) {
      this.assertReusable(pending, derived, input)
      return this.linkPendingPage(pending, input, rendererFence)
    }

    if (this.live.size + this.pending.size >= this.maxLivePartitions) {
      throw new Error('browser_route_partition_capacity')
    }
    persistBrowserRouteSessionBinding(this.dependencies, derived, input.storageScope)
    const promise = this.preparePartition(derived, input, metadata)
    const pendingState = {
      partition: derived.partition,
      bindingFingerprint: derived.bindingFingerprint,
      proxyEndpoint: input.proxyEndpoint,
      viewer: input.viewer ?? 'own-computer',
      promise,
      state: null,
      waiters: 0,
      admitted: false
    }
    this.pending.set(derived.partition, pendingState)
    return this.linkPendingPage(pendingState, input, rendererFence)
  }

  private async linkPendingPage(
    pending: PendingPartition,
    input: {
      browserPageId: string
      pageHostGeneration: number
      rendererWebContentsId: number
    },
    rendererFence: BrowserRouteRendererPrepareFence
  ): Promise<BrowserRouteSessionHandle> {
    if (pending.waiters >= this.maxPagesPerPartition) {
      throw new Error('browser_route_partition_pending_capacity')
    }
    pending.waiters += 1
    try {
      const state = await pending.promise
      pending.state = state
      rendererFence.assertCurrent()
      if (!pending.admitted) {
        this.live.set(state.partition, state)
        this.partitionBySession.set(state.session, state.partition)
        pending.admitted = true
      }
      try {
        return this.linkPage(
          state,
          input.browserPageId,
          input.pageHostGeneration,
          input.rendererWebContentsId
        )
      } catch (error) {
        this.finalizePartitionIfIdle(state)
        throw error
      }
    } finally {
      pending.waiters -= 1
      if (pending.waiters === 0) {
        if (this.pending.get(pending.partition) === pending) {
          this.pending.delete(pending.partition)
        }
        if (!pending.admitted && pending.state) {
          this.clearPartitionPolicies(pending.state)
        }
      }
    }
  }

  private assertReusable(
    state: Pick<PreparedPartition, 'bindingFingerprint' | 'proxyEndpoint' | 'viewer'>,
    derived: DerivedBrowserRoutePartition,
    { proxyEndpoint, viewer = 'own-computer' }: BrowserRoutePreparePageInput
  ): void {
    if (state.bindingFingerprint !== derived.bindingFingerprint) {
      // Re-pairing can change a live jar's owner; trust the persisted binding over its opening fingerprint.
      if (this.dependencies.bindingStore.get(derived.partition) !== derived.bindingFingerprint) {
        throw new Error('browser_route_partition_binding_conflict')
      }
      state.bindingFingerprint = derived.bindingFingerprint
    }
    if (!sameBrowserRouteProxyEndpoint(state.proxyEndpoint, proxyEndpoint)) {
      throw new Error('browser_route_partition_proxy_retarget')
    }
    // What a partition sends through its host is set once, when it is made.
    if (state.viewer !== viewer) {
      throw new Error('browser_route_partition_viewer_mismatch')
    }
  }

  private async preparePartition(
    derived: DerivedBrowserRoutePartition,
    { identity, proxyEndpoint, viewer }: BrowserRoutePreparePageInput,
    profileMetadata?: BrowserClientProfileMetadata
  ): Promise<PreparedPartition> {
    const { browserProfileId } = identity
    const session = await prepareBrowserRouteSessionPolicy({
      ...(profileMetadata ? { profileMetadata } : {}),
      partition: derived.partition,
      browserProfileId,
      proxyEndpoint,
      ...(viewer ? { viewer } : {}),
      dependencies: this.dependencies
    })
    return {
      partition: derived.partition,
      bindingFingerprint: derived.bindingFingerprint,
      browserProfileId,
      proxyEndpoint,
      viewer: viewer ?? 'own-computer',
      session,
      pages: new BrowserRoutePreparedPageLedger(derived.partition, this.maxPagesPerPartition)
    }
  }

  private linkPage(
    state: PreparedPartition,
    browserPageId: string,
    pageHostGeneration: number,
    rendererWebContentsId: number
  ): BrowserRouteSessionHandle {
    const page = state.pages.link(browserPageId, pageHostGeneration, rendererWebContentsId)
    return {
      partition: state.partition,
      release: () => void this.retirePreparedPage(page)
    }
  }

  private settlePageRetirement(state: PreparedPartition, page: BrowserRoutePageAuthority): void {
    let retired = false
    try {
      retired = this.dependencies.retirePageAuthority({
        ...page,
        onRetired: () => this.completePageRetirement(state, page)
      })
    } catch {
      // Keep route policy installed until exact guest destruction can be confirmed.
    }
    if (retired) {
      state.pages.completeRetirement(page)
    }
    this.finalizePartitionIfIdle(state)
  }

  private completePageRetirement(state: PreparedPartition, page: BrowserRoutePageAuthority): void {
    state.pages.completeRetirement(page)
    this.finalizePartitionIfIdle(state)
  }

  private clearPartitionPolicies(state: PreparedPartition): void {
    clearBrowserRouteSessionProxyCaTrust(state.session)
    try {
      this.dependencies.clearPolicies({ partition: state.partition, session: state.session })
    } catch {
      // Retired or unadmitted partitions remain outside admission when policy cleanup fails.
    }
  }

  private finalizePartitionIfIdle(state: PreparedPartition): void {
    if (!state.pages.isIdle() || this.live.get(state.partition) !== state) {
      return
    }
    this.live.delete(state.partition)
    this.clearPartitionPolicies(state)
  }
}
