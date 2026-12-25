import type { z } from 'zod'
import {
  OrcadMigrationCatalogParams,
  OrcadMigrationCatalogReferenceParams,
  OrcadMigrationCommitCatalogParams,
  OrcadMigrationStayedTabsParams
} from '../../../../../shared/rpc-contract/host-management/orcad-migration-params'
import { parseOrcadMigrationManifest } from '../../../../../shared/orcad-migration/orcad-migration-manifest-validation'
import { ORCAD_MIGRATION_SOURCE_NOT_THIS_HOST } from '../../../../../shared/orcad-migration/orcad-migration-source-kind'
import { OrcadMigrationSnapshotChunkRequestSchema } from '../../../../../shared/orcad-migration/orcad-migration-scrollback'
import { OrcadMigrationBlobChunkRequestSchema } from '../../../../../shared/orcad-migration/orcad-migration-blob-transfer'
import {
  assertOrcadMigrationDormantWorkspaceSessionReferences,
  parseOrcadMigrationDormantWorkspaceSession
} from '../../../../../shared/orcad-migration/orcad-migration-dormant-session-validation'
import { assertOrcadMigrationManifestDigest } from '../../../../orcad/migration/orcad-migration-manifest-digest'
import {
  assertOrcadMigrationSourceServedHere,
  servesWslMovedPaneHistory
} from '../../../../orcad/migration/orcad-migration-wsl-destination'
import { defineMethod, type RpcContext } from '../../core'

export const ORCAD_MIGRATION_METHODS = [
  defineMethod({
    name: 'orcad.migration.stageCatalog',
    permission: 'host-admin',
    share: 'not-shared',
    params: OrcadMigrationCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.orcadMigration.stageCatalog(migrationManifest(params), {
        signal: context.signal
      })
    }
  }),
  defineMethod({
    name: 'orcad.migration.commitCatalog',
    permission: 'host-admin',
    share: 'not-shared',
    params: OrcadMigrationCommitCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.orcadMigration.commitCatalog(migrationManifest(params), {
        signal: context.signal,
        ...(params.expectedBlobs ? { expectedBlobs: params.expectedBlobs } : {})
      })
    }
  }),
  defineMethod({
    name: 'orcad.migration.stageSnapshotChunk',
    permission: 'host-admin',
    share: 'not-shared',
    params: OrcadMigrationSnapshotChunkRequestSchema,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.orcadMigration.stageSnapshotChunk(params)
    }
  }),
  // A separate method, not a field on stageSnapshotChunk: an older host would strip the field and
  // stage the bytes as a snapshot.
  defineMethod({
    name: 'orcad.migration.stageBlobChunk',
    permission: 'host-admin',
    share: 'not-shared',
    params: OrcadMigrationBlobChunkRequestSchema,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.orcadMigration.stageBlobChunk(params)
    }
  }),
  defineMethod({
    name: 'orcad.migration.abortCatalog',
    permission: 'host-admin',
    share: 'not-shared',
    params: OrcadMigrationCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.orcadMigration.abortCatalog(migrationManifest(params), {
        signal: context.signal
      })
    }
  }),
  // Why a reference: a source fenced on a manifest no request can carry must still be releasable.
  defineMethod({
    name: 'orcad.migration.abortCatalogByReference',
    permission: 'host-admin',
    share: 'not-shared',
    params: OrcadMigrationCatalogReferenceParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.orcadMigration.abortCatalogByReference(params, {
        signal: context.signal
      })
    }
  }),
  defineMethod({
    name: 'orcad.migration.importStayedTabs',
    permission: 'host-admin',
    share: 'not-shared',
    params: OrcadMigrationStayedTabsParams,
    handler: async ({ migrationId, worktreeId, session: sent }, context) => {
      requireMigrationRuntimeClient(context)
      if (!servesWslMovedPaneHistory()) {
        throw new Error(ORCAD_MIGRATION_SOURCE_NOT_THIS_HOST)
      }
      const session = parseOrcadMigrationDormantWorkspaceSession(sent)
      assertOrcadMigrationDormantWorkspaceSessionReferences({
        session,
        owns: (ownerKey) => ownerKey === worktreeId,
        repositoryIds: new Set()
      })
      return context.runtime.orcadMigration.importStayedTabs(
        { migrationId, worktreeId, session },
        { signal: context.signal }
      )
    }
  }),
  defineMethod({
    name: 'orcad.migration.catalogState',
    permission: 'host-admin',
    share: 'not-shared',
    params: OrcadMigrationCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.orcadMigration.getCatalogState(migrationManifest(params))
    }
  })
]

function migrationManifest(params: z.infer<typeof OrcadMigrationCatalogParams>) {
  const manifest = parseOrcadMigrationManifest(params.manifest)
  // Raw, not parsed: parsing drops fields this host predates, which a newer client signed.
  assertOrcadMigrationManifestDigest(params.manifest)
  assertOrcadMigrationSourceServedHere(manifest.source)
  return manifest
}

function requireMigrationRuntimeClient(context: RpcContext): void {
  if (context.clientKind !== 'runtime' || !context.pairedDeviceId) {
    throw new Error('orcad_migration_runtime_client_required')
  }
}
