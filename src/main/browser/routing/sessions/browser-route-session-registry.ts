import { BrowserClientProfileMetadata } from '#shared/browser/client-hosting/browser-client-profile-switch-protocol'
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
  prepareBrowserRouteSessionPolicy,
  sameBrowserRouteProxyEndpoint,
  setBrowserRouteProxy,
  verifyBrowserRouteProxy,
  type BrowserRouteProxy,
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

  async applyProxy(proxy: BrowserRouteProxy): Promise<void> {
    const updates: Promise<void>[] = []
    for (const state of this.live.values()) {
      if (state.proxy === proxy && state.applied !== proxy.current) {
        updates.push(this.applyCurrentProxy(state))
      }
    }
    await Promise.all(updates)
  }

  private async applyCurrentProxy(state: PreparedPartition, verify = false): Promise<void> {
    while (state.applied !== state.proxy.current) {
      const target = state.proxy.current
      if (!target.certificate) {
        throw new Error('browser_route_partition_proxy_retarget')
      }
      state.applying ??= setBrowserRouteProxy(state.session, target, state.viewer)
        .then(async () => {
          if (verify) {
            await verifyBrowserRouteProxy(state.session, target, state.viewer)
          }
          state.applied = target
        })
        .catch((error: unknown) => {
          if (state.proxy.current === target) {
            throw error
          }
        })
        .finally(() => {
          state.applying = undefined
        })
      await state.applying
      if (!verify && this.live.get(state.partition) !== state) {
        return
      }
    }
  }

  async restorePinnedProxies(): Promise<void> {
    const states = [
      ...this.live.values(),
      ...Array.from(this.pending.values()).filter((p) => !p.admitted)
    ]
    await Promise.all(
      states.map(async (state) => {
        if (!state.proxy.current.certificate) {
          return
        }
        const session =
          'session' in state ? state.session : this.dependencies.getSession(state.partition)
        // A round trip waits for the replacement network context to bind.
        await session.resolveProxy('http://127.0.0.1/')
        const current = 'session' in state ? state : await state.promise
        // An apply started before the restart may have reached only the dead network service.
        if (current.applying) {
          await current.applying.catch(() => {})
        }
        if (
          this.live.get(state.partition) === current ||
          this.pending.get(state.partition) === state
        ) {
          current.applied = undefined
          await this.applyCurrentProxy(current, !('session' in state))
        }
      })
    )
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
    return rekeyBrowserRouteSessionPage(
      this.live,
      previous,
      next,
      this.retirePreparedPage.bind(this)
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

  async preparePage(input: BrowserRoutePreparePageInput): Promise<BrowserRouteSessionHandle> {
    assertBrowserRouteProxyEndpoint(input.proxy.current)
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
    const state = this.live.get(derived.partition)
    if (state) {
      this.assertReusable(state, derived, input)
      while (state.applied !== state.proxy.current) {
        rendererFence.assertCurrent()
        await this.applyCurrentProxy(state)
        if (this.live.get(derived.partition) !== state) {
          throw new Error('browser_route_partition_proxy_retarget')
        }
      }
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
      proxy: input.proxy,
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
      while (!pending.admitted && state.applied !== state.proxy.current) {
        rendererFence.assertCurrent()
        await this.applyCurrentProxy(state, true)
      }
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
          this.clearUnadmittedPartition(pending.state)
        }
      }
    }
  }

  private assertReusable(
    state: Pick<PreparedPartition, 'bindingFingerprint' | 'proxy' | 'viewer'>,
    derived: DerivedBrowserRoutePartition,
    { proxy, viewer = 'own-computer' }: BrowserRoutePreparePageInput
  ): void {
    if (state.bindingFingerprint !== derived.bindingFingerprint) {
      // Re-pairing can change a live jar's owner; trust the persisted binding over its opening fingerprint.
      if (this.dependencies.bindingStore.get(derived.partition) !== derived.bindingFingerprint) {
        throw new Error('browser_route_partition_binding_conflict')
      }
      state.bindingFingerprint = derived.bindingFingerprint
    }
    if (
      state.proxy !== proxy &&
      (proxy.current.certificate ||
        !sameBrowserRouteProxyEndpoint(state.proxy.current, proxy.current))
    ) {
      throw new Error('browser_route_partition_proxy_retarget')
    }
    // What a partition sends through its host is set once, when it is made.
    if (state.viewer !== viewer) {
      throw new Error('browser_route_partition_viewer_mismatch')
    }
  }

  private async preparePartition(
    derived: DerivedBrowserRoutePartition,
    { identity, proxy, viewer }: BrowserRoutePreparePageInput,
    profileMetadata?: BrowserClientProfileMetadata
  ): Promise<PreparedPartition> {
    const { browserProfileId } = identity
    const proxyEndpoint = proxy.current
    const session = await prepareBrowserRouteSessionPolicy({
      ...(profileMetadata ? { profileMetadata } : {}),
      partition: derived.partition,
      browserProfileId,
      proxyEndpoint,
      ...(viewer ? { viewer } : {}),
      isCurrent: () => proxy.current === proxyEndpoint,
      dependencies: this.dependencies
    })
    return {
      partition: derived.partition,
      bindingFingerprint: derived.bindingFingerprint,
      browserProfileId,
      proxy,
      applied: proxyEndpoint,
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

  private clearUnadmittedPartition(state: PreparedPartition): void {
    try {
      this.dependencies.clearPolicies({ partition: state.partition, session: state.session })
    } catch {
      // Unadmitted partitions remain outside every route index.
    }
  }

  private finalizePartitionIfIdle(state: PreparedPartition): void {
    if (!state.pages.isIdle() || this.live.get(state.partition) !== state) {
      return
    }
    this.live.delete(state.partition)
    try {
      this.dependencies.clearPolicies({ partition: state.partition, session: state.session })
    } catch {
      // Retired partitions remain outside admission when policy cleanup is unavailable.
    }
  }
}
