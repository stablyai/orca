import type { HeadlessTabHydrationOptions } from '../restoration/mobile-session-hydration'
import type { SessionTabsInventoryPublication } from './session-tabs-inventory-publication'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { withRuntimeBrowserEngineSessionTabsPass } from '../../browser/installation/runtime-browser-commands-factory'

function assertRequestActive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('client_disconnected')
  }
}

export type SessionTabsInventoryReaderHost = {
  getKnownWorktreeIds(): Iterable<string>
  hydrateRows(worktreeId?: string, options?: HeadlessTabHydrationOptions): void
  refreshPtyRecords(): Promise<PtyControllerInventory | null>
  restoreLiveRows(): void
  collectFrames(
    clientNavigationId: string | undefined,
    options: {
      includeAgentSenders?: boolean
      signal?: AbortSignal
      redoOnChange?: boolean
    }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    changeSequence: number
    provenCurrent: boolean
  }>
  knowsHostOutside(hostIds: ReadonlySet<ExecutionHostId>): boolean
  /** Publishes every list again, for whoever listens. */
  republishAll(): void
}

/** Lists every workspace's session tabs, and says when that list is provably complete. */
export class SessionTabsInventoryReader {
  constructor(
    private readonly publication: SessionTabsInventoryPublication,
    private readonly host: SessionTabsInventoryReaderHost
  ) {}

  async listAll(
    clientNavigationId?: string,
    options?: { includeAgentSenders?: boolean }
  ): Promise<RuntimeMobileSessionTabsResult[]> {
    return (await this.collect(clientNavigationId, { ...options, redoOnChange: true })).snapshots
  }

  async listAllWithChangeSequence(
    clientNavigationId?: string,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    changeSequence: number
  }> {
    const inventory = await this.collect(clientNavigationId, options)
    return { snapshots: inventory.snapshots, changeSequence: inventory.changeSequence }
  }

  async listInventory(
    clientNavigationId?: string,
    signal?: AbortSignal,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{ snapshots: RuntimeMobileSessionTabsResult[]; authoritative?: true }> {
    const { snapshots, authoritative } = await this.collectWithEpoch(clientNavigationId, signal, {
      ...options,
      redoOnChange: true
    })
    return { snapshots, ...(authoritative ? { authoritative } : {}) }
  }

  async listInventoryWithChangeSequence(
    clientNavigationId?: string,
    signal?: AbortSignal,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    authoritative?: true
    changeSequence: number
  }> {
    return await this.collectWithEpoch(clientNavigationId, signal, options)
  }

  supportsAuthority(): boolean {
    return process.env.ORCA_E2E_DISABLE_AUTHORITATIVE_SESSION_TABS_INVENTORY !== '1'
  }

  private async collect(
    clientNavigationId?: string,
    options?: { includeAgentSenders?: boolean; redoOnChange?: boolean },
    signal?: AbortSignal
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    ptyInventory: PtyControllerInventory | null
    changeSequence: number
    provenCurrent: boolean
  }> {
    withRuntimeBrowserEngineSessionTabsPass(() => {
      for (const worktreeId of this.host.getKnownWorktreeIds()) {
        this.host.hydrateRows(worktreeId, {
          allowAttachedWindow: true,
          onlyRuntimeOwnedTerminals: true
        })
      }
      this.host.hydrateRows()
    })
    const ptyInventory = await this.host.refreshPtyRecords()
    this.host.restoreLiveRows()
    const { snapshots, changeSequence, provenCurrent } = await this.host.collectFrames(
      clientNavigationId,
      {
        includeAgentSenders: options?.includeAgentSenders,
        signal,
        redoOnChange: options?.redoOnChange
      }
    )
    return { snapshots, ptyInventory, changeSequence, provenCurrent }
  }

  private async collectWithEpoch(
    clientNavigationId?: string,
    signal?: AbortSignal,
    options?: { includeAgentSenders?: boolean; redoOnChange?: boolean }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    authoritative?: true
    changeSequence: number
  }> {
    assertRequestActive(signal)
    const primedPublicationEpoch = this.publication.getAuthoritativeEpoch()
    const primed = await this.collect(clientNavigationId, options, signal)
    assertRequestActive(signal)
    if (
      primedPublicationEpoch !== null &&
      this.publication.getAuthoritativeEpoch() === primedPublicationEpoch
    ) {
      return await this.settle(primed, clientNavigationId, signal, options)
    }
    while (true) {
      const publicationEpoch = this.publication.getAuthoritativeEpoch()
      if (publicationEpoch === null) {
        await this.publication.waitUntilPublished(signal)
        continue
      }
      const inventory = await this.collect(clientNavigationId, options, signal)
      assertRequestActive(signal)
      if (this.publication.getAuthoritativeEpoch() === publicationEpoch) {
        return await this.settle(inventory, clientNavigationId, signal, options)
      }
    }
  }

  private async settle(
    inventory: {
      snapshots: RuntimeMobileSessionTabsResult[]
      ptyInventory: PtyControllerInventory | null
      changeSequence: number
      provenCurrent: boolean
    },
    clientNavigationId?: string,
    signal?: AbortSignal,
    options?: { includeAgentSenders?: boolean; redoOnChange?: boolean }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    authoritative?: true
    changeSequence: number
  }> {
    if (inventory.provenCurrent && this.isCompletePtyCensus(inventory.ptyInventory)) {
      return {
        snapshots: inventory.snapshots,
        authoritative: true,
        changeSequence: inventory.changeSequence
      }
    }
    if (!inventory.provenCurrent) {
      // Unsettled under sustained churn: never certify authoritative and schedule follow-up delivery.
      this.host.republishAll()
      return { snapshots: inventory.snapshots, changeSequence: inventory.changeSequence }
    }
    const retried = await this.collect(clientNavigationId, options, signal)
    assertRequestActive(signal)
    if (!retried.provenCurrent) {
      this.host.republishAll()
    }
    return { snapshots: retried.snapshots, changeSequence: retried.changeSequence }
  }

  private isCompletePtyCensus(inventory: PtyControllerInventory | null): boolean {
    return !!inventory && !this.host.knowsHostOutside(inventory.queriedHostIds)
  }
}
