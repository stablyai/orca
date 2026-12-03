import type Database from '../../sqlite/sync-database'
import { PipelineV2InvocationReceipt } from '../../../shared/pipelines/v2/pipeline-v2-results'
import { PipelineV2CheckEffect } from './v2/pipeline-v2-check-effect'

export class PipelineEffectJournal {
  constructor(private readonly db: Database.Database) {}
  claim(id: string): boolean {
    return (
      this.db.prepare('INSERT OR IGNORE INTO pipeline_effects (id) VALUES (?)').run(id).changes ===
      1
    )
  }
  settle(id: string, result: unknown): void {
    this.db
      .prepare('UPDATE pipeline_effects SET result = ? WHERE id = ?')
      .run(JSON.stringify(result), id)
  }
  completedCheck(id: string): boolean {
    const row = this.db.prepare('SELECT result FROM pipeline_effects WHERE id = ?').get(id)
    if (typeof row?.result !== 'string') {
      return false
    }
    const result: { processComplete?: boolean } = JSON.parse(row.result)
    return result.processComplete === true
  }

  settleCheck(effect: PipelineV2CheckEffect): void {
    const result = this.db
      .prepare('UPDATE pipeline_effects SET result = ? WHERE id = ? AND result IS NULL')
      .run(JSON.stringify(PipelineV2CheckEffect.parse(effect)), effect.effectId)
    if (result.changes !== 1) {
      throw new Error('pipeline_check_effect_conflict')
    }
  }

  checkReceipt(invocationId: string): PipelineV2CheckEffect | undefined {
    const row = this.db
      .prepare('SELECT result FROM pipeline_effects WHERE id = ?')
      .get(`pipeline-v2:${invocationId}`)
    if (typeof row?.result !== 'string') {
      return undefined
    }
    let raw: unknown
    try {
      raw = JSON.parse(row.result)
    } catch {
      return undefined
    }
    return PipelineV2CheckEffect.safeParse(raw).data
  }

  launchReceipt(invocationId: string) {
    const row = this.db
      .prepare('SELECT result FROM pipeline_effects WHERE id=?')
      .get(`pipeline-v2:${invocationId}`)
    return typeof row?.result === 'string'
      ? PipelineV2InvocationReceipt.parse(JSON.parse(row.result))
      : undefined
  }
}
