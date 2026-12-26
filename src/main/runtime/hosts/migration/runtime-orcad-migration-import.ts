import type {
  OrcadMigrationCatalogAbortResult,
  OrcadMigrationCatalogReference,
  OrcadMigrationCatalogReferenceAbortResult,
  OrcadMigrationCatalogState,
  OrcadMigrationManifest
} from '../../../../shared/orcad-migration/orcad-migration-manifest'
import type {
  OrcadMigrationSnapshotChunkRequest,
  OrcadMigrationSnapshotChunkResult
} from '../../../../shared/orcad-migration/orcad-migration-scrollback'
import type {
  OrcadMigrationBlobChunkRequest,
  OrcadMigrationBlobChunkResult,
  OrcadMigrationBlobDescriptor
} from '../../../../shared/orcad-migration/orcad-migration-blob-transfer'
import type {
  OrcadStayedTabsRequest,
  OrcadStayedTabsImportResult
} from '../../../../shared/orcad-migration/orcad-stayed-tabs-import'
import {
  abortStagedOrcadMigrationCatalogByReferenceDurably,
  abortStagedOrcadMigrationCatalogDurably,
  commitStagedOrcadMigrationCatalogDurably,
  getOrcadMigrationCatalogState,
  stageOrcadMigrationCatalogDurably
} from './orcad-migration-catalog-import'
import type { RuntimeStore, RuntimeStoreParts } from '../../construction/runtime-store-contract'

type MigrationImport = NonNullable<RuntimeStoreParts['orcadCatalogImports']>

export type RuntimeOrcadMigrationImportHost = {
  getStore(): RuntimeStore | null
  requireStore(): RuntimeStore
  catalogCommitted(): void
  /** Throws for a workspace this host does not list. */
  resolveWorkspace(worktreeId: string): Promise<{ id: string }>
  tabsImported(worktreeId: string): void
  hasLiveShells(worktreeId: string): boolean
  canListProcesses(): boolean
  refreshTerminalInventory(): Promise<unknown>
}

/** Imports a workspace catalog migrated from another host, then its terminals' history. */
export class RuntimeOrcadMigrationImport {
  private readonly worktreeHasLiveShells = (worktreeId: string): boolean =>
    this.host.hasLiveShells(worktreeId)

  constructor(private readonly host: RuntimeOrcadMigrationImportHost) {}

  async stageCatalog(
    manifest: OrcadMigrationManifest,
    options: { signal?: AbortSignal } = {}
  ): Promise<OrcadMigrationCatalogState> {
    return stageOrcadMigrationCatalogDurably({
      store: this.requireFlushableMigrationStore('stageOrcadMigrationCatalog'),
      manifest,
      signal: options.signal
    })
  }

  async commitCatalog(
    manifest: OrcadMigrationManifest,
    options: {
      signal?: AbortSignal
      expectedBlobs?: readonly OrcadMigrationBlobDescriptor[]
    } = {}
  ): Promise<OrcadMigrationCatalogState> {
    return commitStagedOrcadMigrationCatalogDurably({
      store: this.requireFlushableMigrationStore('commitStagedOrcadMigrationCatalog'),
      manifest,
      signal: options.signal,
      expectedBlobs: options.expectedBlobs,
      worktreeHasLiveShells: this.worktreeHasLiveShells,
      onDurableCommit: () => {
        this.host.catalogCommitted()
      }
    })
  }

  stageSnapshotChunk(
    request: OrcadMigrationSnapshotChunkRequest
  ): OrcadMigrationSnapshotChunkResult {
    // SAFETY: The virtual Store may differ from the checked Store; preserve its native failure.
    return this.requireMigrationStore('stageOrcadMigrationSnapshotChunk').parts!
      .orcadCatalogImports!.stageOrcadMigrationSnapshotChunk!(request)
  }

  stageBlobChunk(request: OrcadMigrationBlobChunkRequest): OrcadMigrationBlobChunkResult {
    // SAFETY: The virtual Store may differ from the checked Store; preserve its native failure.
    return this.requireMigrationStore('stageOrcadMigrationBlobChunk').parts!.orcadCatalogImports!
      .stageOrcadMigrationBlobChunk!(request)
  }

  async importStayedTabs(
    request: OrcadStayedTabsRequest,
    options: { signal?: AbortSignal } = {}
  ): Promise<OrcadStayedTabsImportResult> {
    await this.host.resolveWorkspace(request.worktreeId)
    const store = this.host.requireStore()
    const stayedTabs = store.parts?.orcadStayedTabs
    if (!stayedTabs?.importStayedTabs || !store.flushPendingOrThrowAsync) {
      throw new Error('runtime_unavailable')
    }
    const result = stayedTabs.importStayedTabs(request)
    if (result.state === 'imported') {
      this.host.tabsImported(request.worktreeId)
    }
    // A repeat too: it may follow an import whose flush failed.
    await store.flushPendingOrThrowAsync({
      signal: options.signal,
      drainToStableGeneration: false
    })
    return result
  }

  async abortCatalog(
    manifest: OrcadMigrationManifest,
    options: { signal?: AbortSignal } = {}
  ): Promise<OrcadMigrationCatalogAbortResult> {
    return abortStagedOrcadMigrationCatalogDurably({
      store: this.requireFlushableMigrationStore('abortStagedOrcadMigrationCatalog'),
      manifest,
      signal: options.signal
    })
  }

  async abortCatalogByReference(
    reference: OrcadMigrationCatalogReference,
    options: { signal?: AbortSignal } = {}
  ): Promise<OrcadMigrationCatalogReferenceAbortResult> {
    return abortStagedOrcadMigrationCatalogByReferenceDurably({
      store: this.requireFlushableMigrationStore('abortStagedOrcadMigrationCatalogByReference'),
      reference,
      signal: options.signal
    })
  }

  getCatalogState(manifest: OrcadMigrationManifest): OrcadMigrationCatalogState {
    return getOrcadMigrationCatalogState({
      store: this.requireMigrationStore('getOrcadMigrationCatalogState'),
      manifest,
      worktreeHasLiveShells: this.worktreeHasLiveShells
    })
  }

  /** Install deferred migrated history after host-shell discovery; unanswered inventory retries on the next catalog query. */
  async installPendingShellHistory(): Promise<void> {
    const store = this.host.getStore()
    // Every daemon start calls this; no pending blobs must cost no inventory.
    if (
      !store?.parts?.orcadBlobInstalls?.installPendingOrcadMigrationReceivedBlobs ||
      !store.parts?.orcadBlobInstalls?.hasPendingOrcadMigrationShellHistory?.()
    ) {
      return
    }
    // Inventory first to find restart-surviving shells; real worktrees preserve their restored orchestration receipts.
    if (this.host.canListProcesses() && !(await this.host.refreshTerminalInventory())) {
      console.warn('[orcad-migration] shell history waits: the terminal inventory did not answer')
      return
    }
    store.parts.orcadBlobInstalls.installPendingOrcadMigrationReceivedBlobs({
      worktreeHasLiveShells: this.worktreeHasLiveShells
    })
  }

  /** A worktree's last shell may just have ended, freeing its history to be installed. */
  installDeferredShellHistory(worktreeId: string): void {
    try {
      this.host
        .getStore()
        ?.parts?.orcadBlobInstalls?.installDeferredOrcadMigrationShellHistory?.(worktreeId, {
          worktreeHasLiveShells: this.worktreeHasLiveShells
        })
    } catch (error) {
      console.error('[orcad-migration] installing deferred shell history failed:', error)
    }
  }

  // Check the captured Store, not a potentially different virtual return.
  private requireMigrationStore(method: keyof MigrationImport): RuntimeStore {
    if (typeof this.host.getStore()?.parts?.orcadCatalogImports?.[method] !== 'function') {
      throw new Error('runtime_unavailable')
    }
    return this.host.requireStore()
  }

  private requireFlushableMigrationStore(method: keyof MigrationImport): RuntimeStore {
    if (typeof this.host.getStore()?.flushPendingOrThrowAsync !== 'function') {
      throw new Error('runtime_unavailable')
    }
    return this.requireMigrationStore(method)
  }
}
