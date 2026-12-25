import { MAX_ORCAD_MIGRATION_STAGED_CATALOGS } from '../../../shared/orcad-migration/orcad-migration-staged-catalog-validation'
import { ORCAD_CATALOG_COMMIT_DOMAINS } from './catalog-commit/orcad-catalog-commit-domains'
import { ORCAD_MIGRATION_MANIFEST_VERSION } from '../../../shared/orcad-migration/orcad-migration-manifest-validation'
import type {
  OrcadMigrationCatalogAbortResult,
  OrcadMigrationCatalogReference,
  OrcadMigrationCatalogReferenceAbortResult,
  OrcadMigrationCatalogState,
  OrcadMigrationImportReceipt,
  OrcadMigrationManifest
} from '../../../shared/orcad-migration/orcad-migration-manifest'
import type {
  OrcadMigrationSnapshotChunkRequest,
  OrcadMigrationSnapshotChunkResult
} from '../../../shared/orcad-migration/orcad-migration-scrollback'
import type {
  OrcadMigrationBlobChunkRequest,
  OrcadMigrationBlobChunkResult,
  OrcadMigrationBlobDescriptor
} from '../../../shared/orcad-migration/orcad-migration-blob-transfer'
import type { RepoCatalog } from '../loading-store/project-catalog/repo-catalog'
import type { OrcadCommitDurability } from './catalog-commit/orcad-commit-durability'
import type { StoreRuntimeState } from '../loading-store/store-runtime-state'

import type { WriteSchedulingOperations } from '../loading-store/profile-writing/write-scheduling'
import {
  applyPreparedOrcadMigrationCatalog,
  assertOrcadMigrationReceiptMatchesManifest,
  assertSameOrcadMigrationManifest,
  prepareOrcadMigrationCatalog,
  type PreparedOrcadMigrationCatalog
} from './catalog-commit/orcad-catalog-records'
import {
  expireOrcadMigrationStages,
  findOrcadMigrationImportReceipt,
  isLiveOrcadMigrationStage,
  recordOrcadMigrationImportReceipt
} from './catalog-commit/orcad-catalog-receipt-ledger'
import {
  abortOrcadMigrationSnapshots,
  assertOrcadMigrationSnapshotsReady,
  commitOrcadMigrationSnapshots,
  inspectOrcadMigrationSnapshotUploads,
  pruneOrcadMigrationSnapshotStaging,
  stageOrcadMigrationSnapshotChunk
} from './terminal-history/orcad-scrollback-snapshot-transfer'
import {
  abortOrcadMigrationBlobs,
  assertOrcadMigrationBlobSetMatches,
  assertOrcadMigrationBlobsReady,
  commitOrcadMigrationBlobs,
  inspectOrcadMigrationBlobUploads,
  pruneOrcadMigrationBlobStaging,
  stageOrcadMigrationBlobChunk
} from './blob-transfer/orcad-migration-blob-staging'
import { withStagedAutomationRunHistory } from './catalog-commit/orcad-staged-automation-run-history'
import { assertOrcadMigrationBlobContentsValid } from './blob-transfer/orcad-migration-blob-installers'
import {
  abortOrcadMigrationCatalogByReference,
  committedMigrations,
  stagedManifests
} from './catalog-commit/orcad-catalog-reference-abort'

type OrcadCatalogImportRuntime = Pick<
  StoreRuntimeState,
  'changes' | 'state' | 'terminalScrollbackSnapshotStorage' | 'orcadMigrationBlobRoot'
>

// Manifests arrive parsed; the RPC boundary verified the digest over the bytes as sent.

export class OrcadCatalogImportPersistence {
  constructor(
    private readonly runtime: OrcadCatalogImportRuntime,
    private readonly repoCatalog: RepoCatalog,
    private readonly scheduling: WriteSchedulingOperations,
    private readonly commits: OrcadCommitDurability
  ) {}

  stageOrcadMigrationCatalog(
    manifest: OrcadMigrationManifest,
    options: { now?: () => Date } = {}
  ): OrcadMigrationCatalogState {
    const now = options.now ?? (() => new Date())
    if (expireOrcadMigrationStages(this.runtime.state, now().getTime())) {
      this.scheduling.scheduleSave(['orcadMigrationStagedCatalogs'])
    }
    pruneOrcadMigrationSnapshotStaging(
      stagedManifests(this.runtime.state),
      this.runtime.terminalScrollbackSnapshotStorage
    )
    pruneOrcadMigrationBlobStaging(
      stagedManifests(this.runtime.state),
      committedMigrations(this.runtime.state),
      this.runtime.orcadMigrationBlobRoot
    )
    const current = migrationCatalogState(this.runtime, manifest)
    if (current.state === 'committed') {
      return current
    }
    prepareOrcadMigrationCatalog(manifest, this.runtime.state)
    if (current.state === 'staged') {
      return current
    }
    const staged = this.runtime.state.orcadMigrationStagedCatalogs ?? []
    if (staged.length >= MAX_ORCAD_MIGRATION_STAGED_CATALOGS) {
      throw new Error('orcad_migration_staging_capacity_exceeded')
    }
    const stagedAt = now().toISOString()
    this.runtime.state.orcadMigrationStagedCatalogs = [
      ...staged,
      {
        version: ORCAD_MIGRATION_MANIFEST_VERSION,
        manifest: structuredClone(manifest),
        stagedAt
      }
    ]
    this.scheduling.scheduleSave(['orcadMigrationStagedCatalogs'])
    return stagedCatalogState(manifest, stagedAt, this.runtime)
  }

  stageOrcadMigrationSnapshotChunk(
    request: OrcadMigrationSnapshotChunkRequest
  ): OrcadMigrationSnapshotChunkResult {
    return stageOrcadMigrationSnapshotChunk({
      stagedManifest:
        stagedManifests(this.runtime.state).find(
          (manifest) => manifest.migrationId === request.migrationId
        ) ?? null,
      storage: this.runtime.terminalScrollbackSnapshotStorage,
      request
    })
  }

  stageOrcadMigrationBlobChunk(
    request: OrcadMigrationBlobChunkRequest
  ): OrcadMigrationBlobChunkResult {
    return stageOrcadMigrationBlobChunk({
      stagedManifest:
        stagedManifests(this.runtime.state).find(
          (manifest) => manifest.migrationId === request.migrationId
        ) ?? null,
      root: this.runtime.orcadMigrationBlobRoot,
      request
    })
  }

  /** Omitted expectedBlobs preserves older senders' commit behavior. */
  commitStagedOrcadMigrationCatalog(
    manifest: OrcadMigrationManifest,
    options: { now?: () => Date; expectedBlobs?: readonly OrcadMigrationBlobDescriptor[] } = {}
  ): OrcadMigrationCatalogState {
    const current = migrationCatalogState(this.runtime, manifest)
    if (current.state === 'committed') {
      return current
    }
    if (current.state !== 'staged') {
      throw new Error('orcad_migration_catalog_not_staged')
    }
    const blobRoot = this.runtime.orcadMigrationBlobRoot
    assertOrcadMigrationSnapshotsReady(manifest, this.runtime.terminalScrollbackSnapshotStorage)
    if (options.expectedBlobs) {
      assertOrcadMigrationBlobSetMatches(manifest, blobRoot, options.expectedBlobs)
    }
    assertOrcadMigrationBlobsReady(manifest, blobRoot)
    assertOrcadMigrationBlobContentsValid(manifest, blobRoot)
    const prepared = prepareOrcadMigrationCatalog(
      withStagedAutomationRunHistory(manifest, blobRoot),
      this.runtime.state
    )
    commitOrcadMigrationSnapshots(manifest, this.runtime.terminalScrollbackSnapshotStorage)
    commitOrcadMigrationBlobs(manifest, blobRoot)
    const receipt = this.commitPreparedCatalog(manifest, prepared, options.now)
    const generationBefore = this.runtime.changes.generation
    this.scheduling.scheduleSave(ORCAD_CATALOG_COMMIT_DOMAINS)
    this.commits.recordCommit(manifest, generationBefore)
    return committedCatalogState(receipt)
  }

  abortStagedOrcadMigrationCatalog(
    manifest: OrcadMigrationManifest
  ): OrcadMigrationCatalogAbortResult {
    const current = migrationCatalogState(this.runtime, manifest)
    if (current.state === 'committed' || current.state === 'absent') {
      return { ...current, aborted: false }
    }
    // Staged rows are dormant and unreferenced outside this stage.
    this.runtime.state.orcadMigrationStagedCatalogs = (
      this.runtime.state.orcadMigrationStagedCatalogs ?? []
    ).filter((entry) => entry.manifest.migrationId !== manifest.migrationId)
    abortOrcadMigrationSnapshots(manifest, this.runtime.terminalScrollbackSnapshotStorage)
    abortOrcadMigrationBlobs(manifest, this.runtime.orcadMigrationBlobRoot)
    this.scheduling.scheduleSave(['orcadMigrationStagedCatalogs'])
    return { ...absentCatalogState(manifest), aborted: true }
  }

  /** Use the stored manifest when the source cannot send one. */
  abortStagedOrcadMigrationCatalogByReference(
    reference: OrcadMigrationCatalogReference
  ): OrcadMigrationCatalogReferenceAbortResult {
    return abortOrcadMigrationCatalogByReference(this.runtime.state, reference, (manifest) =>
      this.abortStagedOrcadMigrationCatalog(manifest)
    )
  }

  getOrcadMigrationCatalogState(manifest: OrcadMigrationManifest): OrcadMigrationCatalogState {
    return migrationCatalogState(this.runtime, manifest)
  }

  hasStagedOrcadMigrationCatalog(now: number = Date.now()): boolean {
    return (this.runtime.state.orcadMigrationStagedCatalogs ?? []).some((entry) =>
      isLiveOrcadMigrationStage(entry.stagedAt, now)
    )
  }

  private commitPreparedCatalog(
    manifest: OrcadMigrationManifest,
    prepared: PreparedOrcadMigrationCatalog,
    now?: () => Date
  ): OrcadMigrationImportReceipt {
    applyPreparedOrcadMigrationCatalog(prepared, this.runtime.state, this.repoCatalog)
    const receipt: OrcadMigrationImportReceipt = {
      version: ORCAD_MIGRATION_MANIFEST_VERSION,
      migrationId: manifest.migrationId,
      manifestSha256: manifest.manifestSha256,
      source: structuredClone(manifest.source),
      importedAt: (now ?? (() => new Date()))().toISOString(),
      repositoryIds: prepared.repositories.map((repo) => repo.id),
      projectGroupIds: prepared.projectGroups.map((group) => group.id),
      folderWorkspaceIds: prepared.folderWorkspaces.map((workspace) => workspace.id)
    }
    this.runtime.state.orcadMigrationStagedCatalogs = (
      this.runtime.state.orcadMigrationStagedCatalogs ?? []
    ).filter((entry) => entry.manifest.migrationId !== manifest.migrationId)
    recordOrcadMigrationImportReceipt(this.runtime.state, receipt)
    return receipt
  }
}

function migrationCatalogState(
  runtime: OrcadCatalogImportRuntime,
  manifest: OrcadMigrationManifest
): OrcadMigrationCatalogState {
  const { state } = runtime
  const receipt = findOrcadMigrationImportReceipt(state, manifest)
  if (receipt) {
    assertCommittedReceipt(receipt, manifest)
    return committedCatalogState(receipt)
  }
  const staged = state.orcadMigrationStagedCatalogs?.find(
    (entry) => entry.manifest.migrationId === manifest.migrationId
  )
  if (!staged) {
    return absentCatalogState(manifest)
  }
  assertSameOrcadMigrationManifest(staged.manifest, manifest)
  return stagedCatalogState(manifest, staged.stagedAt, runtime)
}

// A committed receipt stays authoritative even after live rows and snapshots change.
function assertCommittedReceipt(
  receipt: OrcadMigrationImportReceipt,
  manifest: OrcadMigrationManifest
): void {
  if (receipt.manifestSha256 !== manifest.manifestSha256) {
    throw new Error('orcad_migration_id_reused_with_different_manifest')
  }
  assertOrcadMigrationReceiptMatchesManifest(receipt, manifest)
}

function absentCatalogState(manifest: OrcadMigrationManifest): OrcadMigrationCatalogState {
  return {
    state: 'absent',
    migrationId: manifest.migrationId,
    manifestSha256: manifest.manifestSha256
  }
}

function stagedCatalogState(
  manifest: OrcadMigrationManifest,
  stagedAt: string,
  runtime: OrcadCatalogImportRuntime
): OrcadMigrationCatalogState {
  const snapshotUploads = inspectOrcadMigrationSnapshotUploads(
    manifest,
    runtime.terminalScrollbackSnapshotStorage
  )
  // Omit absent uploads to preserve older hosts' response shape.
  const blobUploads = inspectOrcadMigrationBlobUploads(manifest, runtime.orcadMigrationBlobRoot)
  return {
    state: 'staged',
    migrationId: manifest.migrationId,
    manifestSha256: manifest.manifestSha256,
    stagedAt,
    ...(snapshotUploads ? { snapshotUploads } : {}),
    ...(blobUploads ? { blobUploads } : {})
  }
}

function committedCatalogState(receipt: OrcadMigrationImportReceipt): OrcadMigrationCatalogState {
  return {
    state: 'committed',
    migrationId: receipt.migrationId,
    manifestSha256: receipt.manifestSha256,
    receipt: structuredClone(receipt)
  }
}
