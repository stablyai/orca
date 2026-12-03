import type { PipelineRun } from '../../../shared/pipelines/pipeline-contracts'
import type Database from '../../sqlite/sync-database'

export function readPipelineRequestReceipt(
  db: Database.Database,
  requestId: string,
  digest: string
): PipelineRun | undefined {
  const row = db.prepare('SELECT digest, result FROM pipeline_requests WHERE id = ?').get(requestId)
  if (!row) {
    return undefined
  }
  if (row.digest !== digest) {
    throw new Error('pipeline_request_conflict')
  }
  return JSON.parse(String(row.result))
}
