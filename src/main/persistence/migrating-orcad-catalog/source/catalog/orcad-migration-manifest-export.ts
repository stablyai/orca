import type { StorePartsPick } from '../../../loading-store/store-parts'
import { randomUUID } from 'node:crypto'

import {
  ORCAD_MIGRATION_MANIFEST_VERSION,
  parseOrcadMigrationManifest
} from '#shared/orcad-migration/orcad-migration-manifest-validation'

import type {
  OrcadMigrationCatalogPayload,
  OrcadMigrationManifest
} from '#shared/orcad-migration/orcad-migration-manifest'

import { withOrcadMigrationAutomationRunHistory } from '#shared/orcad-migration/orcad-migration-automation-run-history'

import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../../loading-store/store'
import { collectOrcadMigrationSourceCatalog } from './orcad-source-catalog'
import { computeOrcadMigrationManifestSha256 } from '../../../../orcad/migration/orcad-migration-manifest-digest'
import {
  IDENTITY_ORCAD_MIGRATION_PATH_REWRITER,
  rewriteOrcadMigrationPayloadPaths,
  type OrcadMigrationPathRewriter
} from '../../path-rewrite/orcad-migration-path-rewrite'

import {
  ORCAD_MIGRATION_MANIFEST_TOO_LARGE,
  describeOversizedOrcadMigrationPayload
} from '../../../../managed-server/migration/catalog/orcad-migration-payload-capacity'

import { formatFileSize } from '#shared/text/format-bytes'

import { hasDormantState } from '../dormancy/orcad-migration-dormant-state'
import {
  moveAutomationRunsToBlob,
  type OrcadMigrationExportedBlob
} from '../automations/orcad-automation-run-history-export'

export type OrcadMigrationExportStore = Pick<
  Store,
  'getFolderWorkspaces' | 'getProjectGroups' | 'getRepos'
> &
  StorePartsPick<{ orcadSourceExport: 'collectOrcadMigrationSourceDormantState' }> & {
    /** Groups the server's record wins for: still read for row ownership, never exported. */
    serverOwnedProjectGroupIds?: ReadonlySet<string>
  }

export type OrcadMigrationManifestExportOptions = {
  migrationId?: string
  now?: () => Date
  destinationEnvironmentId?: string
  onlyCatalog?: OrcadMigrationCatalogIds
  /** Maps source paths to destination paths before signing; identity for an SSH host. */
  rewrite?: OrcadMigrationPathRewriter
  /** Re-export a journal written before run history moved out of the manifest, as it was signed. */
  inlineAutomationRuns?: boolean
}

export type OrcadMigrationManifestExport = {
  manifest: OrcadMigrationManifest
  /** The bytes of every blob the manifest names. */
  blobs: OrcadMigrationExportedBlob[]
}

export function createOrcadMigrationManifest(
  store: OrcadMigrationExportStore,
  target: SshTarget,
  options: OrcadMigrationManifestExportOptions = {}
): OrcadMigrationManifest {
  return exportOrcadMigrationManifest(store, target, options).manifest
}

export function exportOrcadMigrationManifest(
  store: OrcadMigrationExportStore,
  target: SshTarget,
  options: OrcadMigrationManifestExportOptions = {}
): OrcadMigrationManifestExport {
  const rewrite = options.rewrite ?? IDENTITY_ORCAD_MIGRATION_PATH_REWRITER
  const collected = restrictCatalog(
    collectOrcadMigrationSourceCatalog(store, target),
    options.onlyCatalog
  )
  const serverOwned = store.serverOwnedProjectGroupIds
  const sourcePayload = serverOwned
    ? {
        ...collected,
        projectGroups: collected.projectGroups.filter((group) => !serverOwned.has(group.id))
      }
    : collected
  const source = {
    sshTargetId: target.id,
    sshTargetGeneration: target.generation ?? null,
    targetLabel: target.label
  }
  const dormantState = store.parts.orcadSourceExport.collectOrcadMigrationSourceDormantState(
    source,
    sourcePayload,
    options.destinationEnvironmentId
  )
  // Select dormant state using source identities before rewriting destination paths.
  const rewritten = rewriteOrcadMigrationPayloadPaths(
    { ...sourcePayload, ...(hasDormantState(dormantState) ? { dormantState } : {}) },
    rewrite
  )
  const { payload, runHistory } = options.inlineAutomationRuns
    ? { payload: rewritten, runHistory: null }
    : moveAutomationRunsToBlob(rewritten, runHistoryTooLarge)
  const unsigned = {
    version: ORCAD_MIGRATION_MANIFEST_VERSION,
    migrationId: options.migrationId ?? randomUUID(),
    createdAt: (options.now ?? (() => new Date()))().toISOString(),
    source,
    payload,
    ...(options.destinationEnvironmentId
      ? { destinationEnvironmentId: options.destinationEnvironmentId }
      : {})
  }
  try {
    // Sign what the journal and the host read back: the parsed form (the parser keeps only the fields
    // it knows) of the JSON (a value with toJSON serializes differently), never the live objects.
    const { manifestSha256: _unsigned, ...normalized } = parseOrcadMigrationManifest({
      ...JSON.parse(JSON.stringify(unsigned)),
      manifestSha256: UNSIGNED_DIGEST
    })
    if (runHistory) {
      // Refuse here what the destination's commit would refuse, while nothing is fenced.
      withOrcadMigrationAutomationRunHistory(normalized, runHistory.bytes.toString('utf8'))
    }
    return {
      manifest: { ...normalized, manifestSha256: computeOrcadMigrationManifestSha256(normalized) },
      blobs: runHistory ? [runHistory] : []
    }
  } catch (error) {
    if (error instanceof Error && error.message === ORCAD_MIGRATION_MANIFEST_TOO_LARGE) {
      throw new Error(describeOversizedOrcadMigrationPayload(payload))
    }
    throw error
  }
}

function runHistoryTooLarge(bytes: number, maxBytes: number): Error {
  return new Error(
    `This SSH host's automation run history is too large to move to its Orca server ` +
      `(${formatFileSize(bytes, 'up')}, limit ${formatFileSize(maxBytes, 'down')}). ` +
      `Delete automations you no longer need from this host's projects; their run history goes ` +
      `with them. Then reconnect. ` +
      `(orcad_migration_automation_run_history_too_large)`
  )
}

const UNSIGNED_DIGEST = '0'.repeat(64)

export type OrcadMigrationCatalogIds = {
  repositoryIds: ReadonlySet<string>
  folderWorkspaceIds: ReadonlySet<string>
  projectGroupIds: ReadonlySet<string>
}

export function orcadMigrationCatalogIds(
  payloads: readonly OrcadMigrationCatalogPayload[]
): OrcadMigrationCatalogIds {
  return {
    repositoryIds: new Set(payloads.flatMap((p) => p.repositories.map((row) => row.id))),
    folderWorkspaceIds: new Set(payloads.flatMap((p) => p.folderWorkspaces.map((row) => row.id))),
    projectGroupIds: new Set(payloads.flatMap((p) => p.projectGroups.map((row) => row.id)))
  }
}

function restrictCatalog(
  payload: OrcadMigrationCatalogPayload,
  ids: OrcadMigrationCatalogIds | undefined
): OrcadMigrationCatalogPayload {
  if (!ids) {
    return payload
  }
  return {
    repositories: payload.repositories.filter((row) => ids.repositoryIds.has(row.id)),
    folderWorkspaces: payload.folderWorkspaces.filter((row) => ids.folderWorkspaceIds.has(row.id)),
    projectGroups: payload.projectGroups.filter((row) => ids.projectGroupIds.has(row.id))
  }
}
