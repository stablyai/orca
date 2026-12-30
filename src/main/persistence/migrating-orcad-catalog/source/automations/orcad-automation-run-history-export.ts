import { createHash } from 'node:crypto'
import {
  orcadMigrationAutomationRunHistoryBlob,
  serializeOrcadMigrationAutomationRunHistory
} from '#shared/orcad-migration/orcad-migration-automation-run-history'
import {
  ORCAD_MIGRATION_BLOB_KIND_CONTRACTS,
  type OrcadMigrationBlobDescriptor
} from '#shared/orcad-migration/orcad-migration-blob-transfer'
import type { OrcadMigrationCatalogPayload } from '#shared/orcad-migration/orcad-migration-manifest'

export type OrcadMigrationExportedBlob = {
  descriptor: OrcadMigrationBlobDescriptor
  bytes: Buffer
}

/** Run history scales with every run ever kept, so it travels beside the manifest, never in it. */
export function moveAutomationRunsToBlob(
  payload: OrcadMigrationCatalogPayload,
  tooLarge: (bytes: number, maxBytes: number) => Error
): {
  payload: OrcadMigrationCatalogPayload
  runHistory: OrcadMigrationExportedBlob | null
} {
  if (!payload.dormantState?.automationRuns?.length) {
    return { payload, runHistory: null }
  }
  const { automationRuns, ...dormantState } = payload.dormantState
  // The JSON round trip matches what the manifest's own normalization keeps.
  const bytes = Buffer.from(
    serializeOrcadMigrationAutomationRunHistory(JSON.parse(JSON.stringify(automationRuns))),
    'utf8'
  )
  const maxBytes = ORCAD_MIGRATION_BLOB_KIND_CONTRACTS['automation-run-history'].maxBytes
  if (bytes.length > maxBytes) {
    throw tooLarge(bytes.length, maxBytes)
  }
  const ref = { sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length }
  return {
    payload: {
      ...payload,
      dormantState: { ...dormantState, automationRunHistory: ref }
    },
    runHistory: { descriptor: orcadMigrationAutomationRunHistoryBlob(ref), bytes }
  }
}
