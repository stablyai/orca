import type {
  OrcadMigrationCatalogAbortResult,
  OrcadMigrationCatalogReference,
  OrcadMigrationCatalogReferenceAbortResult,
  OrcadMigrationCatalogState,
  OrcadMigrationManifest
} from '#shared/orcad-migration/orcad-migration-manifest'
import type {
  OrcadMigrationSnapshotChunkRequest,
  OrcadMigrationSnapshotChunkResult
} from '#shared/orcad-migration/orcad-migration-scrollback'
import type {
  OrcadMigrationBlobChunkRequest,
  OrcadMigrationBlobChunkResult
} from '#shared/orcad-migration/orcad-migration-blob-transfer'

export type OrcadMigrationDestinationCatalog = {
  readState: (manifest: OrcadMigrationManifest) => Promise<OrcadMigrationCatalogState>
  stage: (manifest: OrcadMigrationManifest) => Promise<OrcadMigrationCatalogState>
  commit: (manifest: OrcadMigrationManifest) => Promise<OrcadMigrationCatalogState>
  abort: (manifest: OrcadMigrationManifest) => Promise<OrcadMigrationCatalogAbortResult>
  /** Use identity-only abort when the journal's full manifest cannot fit a request. */
  abortByReference: (
    manifest: OrcadMigrationCatalogReference
  ) => Promise<OrcadMigrationCatalogReferenceAbortResult>
  stageChunk: (
    request: OrcadMigrationSnapshotChunkRequest
  ) => Promise<OrcadMigrationSnapshotChunkResult>
  /** Read fresh before blobs are sent: each blob kind needs its own capability. */
  readCapabilities: () => Promise<readonly string[]>
  stageBlobChunk: (
    request: OrcadMigrationBlobChunkRequest
  ) => Promise<OrcadMigrationBlobChunkResult>
}
