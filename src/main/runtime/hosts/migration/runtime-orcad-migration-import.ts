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
import {
  abortStagedOrcadMigrationCatalogByReferenceDurably,
  abortStagedOrcadMigrationCatalogDurably,
  commitStagedOrcadMigrationCatalogDurably,
  getOrcadMigrationCatalogState,
  stageOrcadMigrationCatalogDurably
} from './orcad-migration-catalog-import'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type MigrationStoreKey =
  | 'stageOrcadMigrationCatalog'
  | 'commitStagedOrcadMigrationCatalog'
  | 'stageOrcadMigrationSnapshotChunk'
  | 'stageOrcadMigrationBlobChunk'
  | 'abortStagedOrcadMigrationCatalog'
  | 'abortStagedOrcadMigrationCatalogByReference'
  | 'getOrcadMigrationCatalogState'
  | 'flushPendingOrThrowAsync'

export type RuntimeOrcadMigrationImportHost = {
  getStore(): RuntimeStore | null
  requireStore(): RuntimeStore
  catalogCommitted(): void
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
      store: this.requireMigrationStore('stageOrcadMigrationCatalog', 'flushPendingOrThrowAsync'),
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
      store: this.requireMigrationStore(
        'commitStagedOrcadMigrationCatalog',
        'flushPendingOrThrowAsync'
      ),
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
    return this.requireMigrationStore('stageOrcadMigrationSnapshotChunk')
      .stageOrcadMigrationSnapshotChunk!(request)
  }

  stageBlobChunk(request: OrcadMigrationBlobChunkRequest): OrcadMigrationBlobChunkResult {
    // SAFETY: The virtual Store may differ from the checked Store; preserve its native failure.
    return this.requireMigrationStore('stageOrcadMigrationBlobChunk').stageOrcadMigrationBlobChunk!(
      request
    )
  }

  async abortCatalog(
    manifest: OrcadMigrationManifest,
    options: { signal?: AbortSignal } = {}
  ): Promise<OrcadMigrationCatalogAbortResult> {
    return abortStagedOrcadMigrationCatalogDurably({
      store: this.requireMigrationStore(
        'abortStagedOrcadMigrationCatalog',
        'flushPendingOrThrowAsync'
      ),
      manifest,
      signal: options.signal
    })
  }

  async abortCatalogByReference(
    reference: OrcadMigrationCatalogReference,
    options: { signal?: AbortSignal } = {}
  ): Promise<OrcadMigrationCatalogReferenceAbortResult> {
    return abortStagedOrcadMigrationCatalogByReferenceDurably({
      store: this.requireMigrationStore(
        'abortStagedOrcadMigrationCatalogByReference',
        'flushPendingOrThrowAsync'
      ),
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
      !store?.installPendingOrcadMigrationReceivedBlobs ||
      !store.hasPendingOrcadMigrationShellHistory?.()
    ) {
      return
    }
    // Inventory first to find restart-surviving shells; real worktrees preserve their restored orchestration receipts.
    if (this.host.canListProcesses() && !(await this.host.refreshTerminalInventory())) {
      console.warn('[orcad-migration] shell history waits: the terminal inventory did not answer')
      return
    }
    store.installPendingOrcadMigrationReceivedBlobs({
      worktreeHasLiveShells: this.worktreeHasLiveShells
    })
  }

  /** A worktree's last shell may just have ended, freeing its history to be installed. */
  installDeferredShellHistory(worktreeId: string): void {
    try {
      this.host.getStore()?.installDeferredOrcadMigrationShellHistory?.(worktreeId, {
        worktreeHasLiveShells: this.worktreeHasLiveShells
      })
    } catch (error) {
      console.error('[orcad-migration] installing deferred shell history failed:', error)
    }
  }

  // Check the captured Store, not a potentially different virtual return.
  private requireMigrationStore(...methods: MigrationStoreKey[]): RuntimeStore {
    const store = this.host.getStore()
    if (!store || methods.some((method) => typeof store[method] !== 'function')) {
      throw new Error('runtime_unavailable')
    }
    return this.host.requireStore()
  }
}
