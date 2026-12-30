import { afterEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import type {
  WorkerListResult,
  WorkerProjection,
  WorkerShowResult
} from '#shared/orchestration/workers/orchestration-worker-view-results'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_OBSERVATION_HANDLERS } from './worker-observation-handlers'
import { ORCHESTRATION_WORKER_TERMINAL_HANDLERS } from './worker-terminal-handlers'

afterEach(() => {
  vi.restoreAllMocks()
})

function makeProjection(pendingQuestionId?: string): WorkerProjection {
  return {
    runId: 'run_1',
    provider: { id: 'codex', model: null },
    host: { id: 'local' },
    workspace: { id: 'repo::wt' },
    stage: { activity: 'waiting' },
    liveness: { verdict: 'live' },
    nextAction: { argv: ['orchestration', 'worker-show', '--dispatch', 'ctx_worker1'] },
    attention: { categories: ['input'], requiresAction: true },
    ...(pendingQuestionId ? { pendingQuestionId } : {})
  }
}

function makeShowResult(pendingQuestionId?: string): WorkerShowResult {
  return {
    dispatch: { id: 'ctx_worker1', taskId: 'task_1', runId: 'run_1', status: 'dispatched' },
    worker: {
      dispatchId: 'ctx_worker1',
      state: 'ready',
      stage: 'dispatched',
      agentTerminalHandle: 'term_worker',
      worktreeId: 'repo::wt'
    },
    projection: makeProjection(pendingQuestionId),
    observation: { agentWait: null }
  }
}

function makeListResult(pendingQuestionId?: string): WorkerListResult {
  return {
    workers: [
      {
        dispatchId: 'ctx_worker1',
        taskId: 'task_1',
        runId: 'run_1',
        workerState: 'ready',
        dispatchStatus: 'dispatched',
        agentTerminalHandle: 'term_worker',
        terminalState: 'active',
        projection: makeProjection(pendingQuestionId)
      }
    ],
    counts: { active: 1 },
    page: { hasMore: false, nextCursor: null, total: 1 }
  }
}

async function runHandler(
  command: 'orchestration worker-show' | 'orchestration worker-list',
  result: WorkerShowResult | WorkerListResult,
  flags: Map<string, string | boolean>,
  json: boolean
): Promise<string> {
  const client = new RuntimeClient(tmpdir(), 1_000, null, null)
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'rpc-1',
    ok: true,
    result,
    _meta: { runtimeId: 'local' }
  })
  const lines: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    lines.push(String(line))
  })
  try {
    const handler =
      command === 'orchestration worker-show'
        ? ORCHESTRATION_WORKER_OBSERVATION_HANDLERS[command]
        : ORCHESTRATION_WORKER_TERMINAL_HANDLERS[command]
    await handler({ flags, client, cwd: tmpdir(), json })
  } finally {
    log.mockRestore()
  }
  return lines.join('\n')
}

it('prints pendingQuestionId in default and --full outputs for worker-show and worker-list', async () => {
  const qid = 'msg_q123456'
  const showResult = makeShowResult(qid)
  const listResult = makeListResult(qid)

  const showDefaultJson = JSON.parse(
    await runHandler(
      'orchestration worker-show',
      showResult,
      new Map([['dispatch', 'ctx_worker1']]),
      true
    )
  )
  expect(showDefaultJson.result).toMatchObject({
    attention: ['input'],
    pendingQuestionId: qid
  })

  const showDefaultText = await runHandler(
    'orchestration worker-show',
    showResult,
    new Map([['dispatch', 'ctx_worker1']]),
    false
  )
  expect(showDefaultText).toContain(`pendingQuestionId=${qid}`)

  const showFullText = await runHandler(
    'orchestration worker-show',
    showResult,
    new Map<string, string | boolean>([
      ['dispatch', 'ctx_worker1'],
      ['full', true]
    ]),
    false
  )
  expect(showFullText).toContain('Attention: input')
  expect(showFullText).toContain(`Pending question: ${qid} (answer with `)
  expect(showFullText).toContain(`orchestration reply --id ${qid} --body '...')`)

  const listDefaultJson = JSON.parse(
    await runHandler('orchestration worker-list', listResult, new Map([['run', 'run_1']]), true)
  )
  expect(listDefaultJson.result.workers[0]).toMatchObject({
    attention: ['input'],
    pendingQuestionId: qid
  })

  const listDefaultText = await runHandler(
    'orchestration worker-list',
    listResult,
    new Map([['run', 'run_1']]),
    false
  )
  expect(listDefaultText).toContain(`pendingQuestionId=${qid}`)

  const listFullText = await runHandler(
    'orchestration worker-list',
    listResult,
    new Map<string, string | boolean>([
      ['run', 'run_1'],
      ['full', true]
    ]),
    false
  )
  expect(listFullText).toContain(`attention=input question=${qid} liveness=live`)
})

it('omits pending question output when an older host returns no pendingQuestionId', async () => {
  const showResult = makeShowResult(undefined)
  const listResult = makeListResult(undefined)

  const showDefaultJson = JSON.parse(
    await runHandler(
      'orchestration worker-show',
      showResult,
      new Map([['dispatch', 'ctx_worker1']]),
      true
    )
  )
  expect(showDefaultJson.result.attention).toEqual(['input'])
  expect(showDefaultJson.result).not.toHaveProperty('pendingQuestionId')

  const showFullText = await runHandler(
    'orchestration worker-show',
    showResult,
    new Map<string, string | boolean>([
      ['dispatch', 'ctx_worker1'],
      ['full', true]
    ]),
    false
  )
  expect(showFullText).toContain('Attention: input')
  expect(showFullText).not.toContain('Pending question:')

  const listDefaultJson = JSON.parse(
    await runHandler('orchestration worker-list', listResult, new Map([['run', 'run_1']]), true)
  )
  expect(listDefaultJson.result.workers[0].attention).toEqual(['input'])
  expect(listDefaultJson.result.workers[0]).not.toHaveProperty('pendingQuestionId')

  const listFullText = await runHandler(
    'orchestration worker-list',
    listResult,
    new Map<string, string | boolean>([
      ['run', 'run_1'],
      ['full', true]
    ]),
    false
  )
  expect(listFullText).toContain('attention=input liveness=live')
  expect(listFullText).not.toContain('question=')
})
