import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const WORKER_HANDLE = 'term_worker'
const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

describe('send to a Dispatch whose worker waits on its own question', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('delivers, names the question to reply to, and forgets it once answered', async () => {
    const state = harness.setup()
    const { db, runtime, ctx } = state
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? harness.coordinatorPaneKey
        : handle === WORKER_HANDLE
          ? WORKER_PANE
          : null
    )
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const task = db.createTask({ spec: 'Pick a port' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: WORKER_HANDLE,
      paneKey: WORKER_PANE,
      processIncarnation: `runtime_test:${WORKER_HANDLE}:1`,
      worktreeId: 'repo_1::/tmp/wt',
      effects: [],
      setupState: 'not_applicable'
    })
    db.markWorkerDispatchReady(dispatch.id)

    const asked = await harness.call(
      'orchestration.ask',
      { from: WORKER_HANDLE, question: 'Which port?', wait: false },
      ctx
    )
    const questionId =
      asked &&
      typeof asked === 'object' &&
      'messageId' in asked &&
      typeof asked.messageId === 'string'
        ? asked.messageId
        : ''
    expect(questionId).toMatch(/^msg_/)

    const sendStatus = (body: string) =>
      harness.call(
        'orchestration.send',
        { from: 'term_coord', to: `dispatch:${dispatch.id}`, subject: 'Port', body },
        ctx
      )
    const show = () => harness.call('orchestration.workerShow', { dispatch: dispatch.id }, ctx)
    const list = () => harness.call('orchestration.workerList', {}, ctx)

    expect(await sendStatus('Use 8080')).toMatchObject({
      message: { to_handle: `dispatch:${dispatch.id}`, body: 'Use 8080' },
      warnings: [
        {
          code: 'pending_question',
          recipient: `dispatch:${dispatch.id}`,
          pendingQuestionId: questionId,
          message: expect.stringContaining(`orchestration reply --id ${questionId} `)
        }
      ]
    })
    expect(await show()).toMatchObject({ projection: { pendingQuestionId: questionId } })
    expect(await list()).toMatchObject({
      workers: [
        {
          dispatchId: dispatch.id,
          projection: {
            pendingQuestionId: questionId,
            attention: { categories: expect.arrayContaining(['input']) }
          }
        }
      ]
    })

    await harness.call(
      'orchestration.reply',
      { id: questionId, from: 'term_coord', body: 'Use 8080' },
      ctx
    )

    const afterReply = await sendStatus('Also open 8443')
    expect(afterReply).toMatchObject({ message: { body: 'Also open 8443' } })
    expect(afterReply).not.toHaveProperty('warnings')
    expect(await show()).not.toHaveProperty('projection.pendingQuestionId')
    const answered = await list()
    expect(answered).not.toHaveProperty('workers.0.projection.pendingQuestionId')
    expect(answered).toMatchObject({
      workers: [
        {
          dispatchId: dispatch.id,
          projection: { attention: { categories: expect.not.arrayContaining(['input']) } }
        }
      ]
    })
  })
})
