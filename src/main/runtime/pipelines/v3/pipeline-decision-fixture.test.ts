import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import * as z from 'zod'
import { PipelineEdge } from '../../../../shared/pipelines/v3/pipeline-conditions'
import Database from '../../../sqlite/sync-database'
import {
  initializePipelineDecisionSchema,
  PipelineDecisionJournal
} from './pipeline-decision-journal'
import { decidePipelineTransition } from './pipeline-transition-decision'

const Findings = z.array(z.strictObject({ id: z.string().min(1) }))
const AssessOutput = z.strictObject({ findingsCount: z.number().int().nonnegative().optional() })
const FixerOutput = z.strictObject({})

function produceOutput(findings: unknown) {
  return AssessOutput.parse({ findingsCount: Findings.parse(findings).length })
}

// All fixture outputs are flat integer records. Assembly supplies canonical-json@1.
function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

const plan = {
  maxVisits: 2,
  stages: [
    {
      id: 'assess',
      maxVisits: 1,
      outputSchema: AssessOutput,
      edges: PipelineEdge.array().parse([
        {
          id: 'fix-findings',
          on: 'accepted',
          when: { op: 'ge', key: 'findingsCount', value: 1 },
          to: { stageId: 'fixer' }
        },
        { id: 'skip-fixer', on: 'accepted', to: { end: 'completed' } }
      ])
    },
    { id: 'fixer', maxVisits: 1, outputSchema: FixerOutput, edges: [] }
  ]
}

test('a validated finding count routes once across decision and visit recovery', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-pipeline-conditions-'))
  const file = join(directory, 'pipeline.sqlite')
  let db = new Database(file)
  try {
    initializePipelineDecisionSchema(db)
    db.exec('CREATE TABLE fixture_next_visits (run_id TEXT PRIMARY KEY, stage_id TEXT NOT NULL)')
    const decide = (runId: string, output: unknown, nextStage = 'fixer') => {
      const subject = {
        hostId: 'fixture-host',
        workspaceInstanceId: 'fixture-instance',
        runId,
        runRevision: 2,
        visitId: `${runId}:visit:1`,
        stageId: 'assess',
        invocationId: `${runId}:invocation:1`,
        definitionDigest: digest({ plan: 'findings', nextStage })
      }
      const journal = new PipelineDecisionJournal(db)
      db.exec('BEGIN IMMEDIATE')
      try {
        let record = journal.read(subject)
        if (!record) {
          const assess = plan.stages[0]
          record = journal.record(
            decidePipelineTransition(
              {
                subject,
                plan: {
                  ...plan,
                  stages: [
                    {
                      ...assess,
                      edges: [{ ...assess.edges[0], to: { stageId: nextStage } }, assess.edges[1]]
                    },
                    plan.stages[1]
                  ]
                },
                visits: [{ id: subject.visitId, stageId: 'assess' }],
                inputs: { runInputDigest: digest({}), boundInputDigest: digest({}), bindings: [] },
                pins: {
                  router: 'pipeline-router@1',
                  conditionEvaluator: 'typed-conditions@1',
                  capabilities: { 'router.typedConditions': 1 }
                },
                fact: {
                  state: 'accepted',
                  output,
                  pin: {
                    candidateId: `${runId}:candidate:1`,
                    outputDigest: digest(output),
                    evidence: {
                      kind: 'checks',
                      receipt: { receiptId: 'findings', digest: digest(output) }
                    }
                  }
                }
              },
              { digest, validateOutput: (schema, value) => schema.parse(value) },
              () => ({
                state: 'approved',
                exportsDigest: digest(FixerOutput.parse({})),
                bindings: []
              })
            )
          )
          if (record.decision.kind === 'next') {
            db.prepare('INSERT INTO fixture_next_visits VALUES (?, ?)').run(
              runId,
              record.decision.stageId
            )
          }
        }
        db.exec('COMMIT')
        return record
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }

    assert.deepEqual(decide('empty', produceOutput([])).decision, {
      kind: 'terminal',
      edgeId: 'skip-fixer',
      end: 'completed'
    })
    const nonempty = produceOutput([{ id: 'broken-link' }])
    const chosen = decide('nonempty', nonempty)
    assert.deepEqual(chosen.decision, { kind: 'next', edgeId: 'fix-findings', stageId: 'fixer' })
    assert.deepEqual(chosen.tested, [{ edgeId: 'fix-findings', disposition: 'matched' }])
    assert.deepEqual(decide('missing', {}).decision, {
      kind: 'hold',
      edgeId: 'fix-findings',
      reason: 'missing'
    })
    assert.deepEqual(decide('invalid', { findingsCount: '1' }).decision, {
      kind: 'hold',
      edgeId: null,
      reason: 'invalid_output'
    })
    assert.deepEqual(decide('cycle', nonempty, 'assess').decision, {
      kind: 'hold',
      edgeId: 'fix-findings',
      reason: 'visit_limit'
    })

    db.close()
    db = new Database(file)
    assert.deepEqual(decide('nonempty', undefined), chosen)
    assert.deepEqual(
      db
        .prepare('SELECT run_id, stage_id FROM fixture_next_visits ORDER BY run_id')
        .all()
        .map((row) => [row.run_id, row.stage_id]),
      [['nonempty', 'fixer']]
    )
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
