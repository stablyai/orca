import type { OrchestrationSchemaFingerprint } from '../schema/prepare-orchestration-schema'

export const ORCHESTRATION_SCHEMA_PREP_ENTRY_FILENAME = 'orchestration-schema-prep-entry.js'

export type OrchestrationSchemaPrepResponse =
  | { type: 'prepared'; fingerprint: OrchestrationSchemaFingerprint }
  | { type: 'skipped' }
  | { type: 'failed'; message: string }
