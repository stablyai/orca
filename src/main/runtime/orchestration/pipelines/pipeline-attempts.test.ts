import { expect, it } from 'vitest'
import { pipelineSchema } from '#shared/pipelines/pipeline-schema'
import { latestStages, planFixRound } from './pipeline-attempts'
import type { PipelineStageRow, PipelineStageStatus } from './store/pipeline-store-protocol'

const definition = pipelineSchema.parse({
  version: 1,
  id: 'fix',
  name: 'Fix',
  stages: [
    {
      id: 'dev',
      type: 'agent',
      needs: [],
      agent: 'claude',
      model: 'sonnet',
      effort: 'high',
      permission: 'ask',
      worktree: 'current',
      prompt: 'Implement'
    },
    { id: 'lint', type: 'command', needs: ['dev'], run: 'lint', timeoutMin: 1 },
    {
      id: 'tests',
      type: 'command',
      needs: ['lint'],
      run: 'test',
      timeoutMin: 1,
      onFailure: { fixWith: 'dev', rerun: ['lint'], maxAttempts: 2 }
    },
    { id: 'after', type: 'command', needs: ['tests'], run: 'after', timeoutMin: 1 }
  ]
})

let taskIds = 0
const newTaskId = (): string => `task_${++taskIds}`

function row(
  stage: string,
  attempt: number,
  status: PipelineStageStatus,
  result: string | null = null,
  origin: object | null = null
): PipelineStageRow {
  return {
    pipeline_run_id: 'run',
    stage_id: stage,
    attempt,
    task_id: `${stage}_${attempt}`,
    kind: stage === 'dev' ? 'agent' : 'command',
    status,
    started_at: null,
    ended_at: null,
    result,
    origin: origin && JSON.stringify(origin)
  }
}

it('fixes first, reruns the failed and listed stages after it, and stops when rounds run out', () => {
  let rows = [
    row('dev', 1, 'completed'),
    row('lint', 1, 'completed'),
    row('tests', 1, 'failed', '{"code":1,"stdout":"first"}'),
    row('after', 1, 'pending')
  ]
  const first = planFixRound(definition, rows, rows[2], newTaskId)
  expect(first).toMatchObject({
    attempts: [
      {
        stageId: 'dev',
        attempt: 2,
        kind: 'agent',
        origin: { fixing: { stage: 'tests', attempt: 1 } }
      },
      { stageId: 'lint', attempt: 2, origin: { after: { stage: 'dev', attempt: 2 } } },
      { stageId: 'tests', attempt: 2, origin: { after: { stage: 'dev', attempt: 2 } } }
    ]
  })
  // A stage that never ran is not given a second attempt.
  expect(first && 'attempts' in first && first.attempts).toHaveLength(3)

  rows = [
    ...rows,
    row('dev', 2, 'completed', null, { fixing: { stage: 'tests', attempt: 1 } }),
    row('lint', 2, 'completed', null, { after: { stage: 'dev', attempt: 2 } }),
    row('tests', 2, 'failed', '{"code":1,"stdout":"second"}', {
      after: { stage: 'dev', attempt: 2 }
    })
  ]
  expect(latestStages(rows).map((stage) => `${stage.stage_id}:${stage.attempt}`)).toEqual([
    'dev:2',
    'lint:2',
    'tests:2',
    'after:1'
  ])
  expect(planFixRound(definition, rows, rows[6], newTaskId)).toMatchObject({
    attempts: [
      { stageId: 'dev', attempt: 3 },
      { stageId: 'lint', attempt: 3 },
      { stageId: 'tests', attempt: 3 }
    ]
  })

  rows = [
    ...rows,
    row('dev', 3, 'completed', null, { fixing: { stage: 'tests', attempt: 2 } }),
    row('lint', 3, 'completed'),
    row('tests', 3, 'failed', '{"code":1,"stdout":"third"}')
  ]
  expect(planFixRound(definition, rows, rows[9], newTaskId)).toEqual({
    stop: 'Stage tests still failed after 2 fix attempt(s)'
  })
})

it('stops when a fix left the failure exactly as it was', () => {
  const rows = [
    row('dev', 1, 'completed'),
    row('lint', 1, 'completed'),
    row('tests', 1, 'failed', '{"code":1,"stdout":"same"}'),
    row('dev', 2, 'completed', null, { fixing: { stage: 'tests', attempt: 1 } }),
    row('lint', 2, 'completed'),
    row('tests', 2, 'failed', '{"code":1,"stdout":"same"}')
  ]
  expect(planFixRound(definition, rows, rows[5], newTaskId)).toEqual({
    stop: 'Stage tests failed the same way after a fix'
  })
})

it('reruns stages that already ran after a rerun stage, and none without recovery', () => {
  const rerunUpstream = pipelineSchema.parse({
    ...definition,
    stages: definition.stages.map((stage) =>
      stage.id === 'after'
        ? { ...stage, onFailure: { fixWith: 'dev', rerun: ['lint'], maxAttempts: 1 } }
        : { ...stage, onFailure: undefined }
    )
  })
  const rows = [
    row('dev', 1, 'completed'),
    row('lint', 1, 'completed'),
    row('tests', 1, 'completed'),
    row('after', 1, 'failed', '{"code":2}')
  ]
  const round = planFixRound(rerunUpstream, rows, rows[3], newTaskId)
  expect(round && 'attempts' in round && round.attempts.map((attempt) => attempt.stageId)).toEqual([
    'dev',
    'lint',
    'tests',
    'after'
  ])
  expect(planFixRound(rerunUpstream, rows, rows[2], newTaskId)).toBeNull()
})
