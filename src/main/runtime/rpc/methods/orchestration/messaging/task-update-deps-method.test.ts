import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

describe('orchestration.taskUpdate --deps', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('rewrites deps with the readiness they imply, in both directions', async () => {
    const { db, ctx } = harness.setup()
    const dependency = db.tasks.createTask({ spec: 'Dependency' })
    const task = db.tasks.createTask({ spec: 'Dependent', deps: [dependency.id] })
    const depsOn = JSON.stringify([dependency.id])

    await expect(
      harness.call('orchestration.taskUpdate', { id: task.id, deps: '[]' }, ctx)
    ).resolves.toMatchObject({ task: { id: task.id, deps: '[]', status: 'ready' } })
    await expect(
      harness.call('orchestration.taskUpdate', { id: task.id, deps: depsOn }, ctx)
    ).resolves.toMatchObject({ task: { id: task.id, deps: depsOn, status: 'pending' } })

    db.taskStatus.updateTaskStatus(dependency.id, 'completed')
    await expect(
      harness.call('orchestration.taskUpdate', { id: task.id, deps: depsOn }, ctx)
    ).resolves.toMatchObject({ task: { id: task.id, deps: depsOn, status: 'ready' } })
  })

  it('applies deps before an explicit --status, which is the final word', async () => {
    const { db, ctx } = harness.setup()
    const dependency = db.tasks.createTask({ spec: 'Dependency' })
    const task = db.tasks.createTask({ spec: 'Dependent', deps: [dependency.id] })

    await expect(
      harness.call(
        'orchestration.taskUpdate',
        { id: task.id, deps: '[]', status: 'blocked', result: 'waiting on review' },
        ctx
      )
    ).resolves.toMatchObject({
      task: { id: task.id, deps: '[]', status: 'blocked', result: 'waiting on review' }
    })
  })

  it('rolls the deps edit back when the combined --status is refused', async () => {
    const { db, ctx } = harness.setup()
    const dependency = db.tasks.createTask({ spec: 'Dependency' })
    const task = db.tasks.createTask({ spec: 'Dependent', deps: [dependency.id] })

    // No active Dispatch: `dispatched` is refused after the deps edit already ran.
    await expect(
      harness.call(
        'orchestration.taskUpdate',
        { id: task.id, deps: '[]', status: 'dispatched' },
        ctx
      )
    ).rejects.toMatchObject({ code: 'task_not_startable' })
    expect(db.tasks.getTask(task.id)).toMatchObject({
      status: 'pending',
      deps: JSON.stringify([dependency.id])
    })
  })

  it('refuses to rewrite deps under a dispatched Task and keeps its deps', async () => {
    const { db, ctx } = harness.setup()
    const dependency = db.tasks.createTask({ spec: 'Dependency' })
    const task = db.tasks.createTask({ spec: 'Dispatched work' })
    await harness.call(
      'orchestration.dispatch',
      { task: task.id, to: 'term_coord', from: 'term_coord' },
      ctx
    )

    await expect(
      harness.call(
        'orchestration.taskUpdate',
        { id: task.id, deps: JSON.stringify([dependency.id]) },
        ctx
      )
    ).rejects.toMatchObject({ code: 'task_not_startable' })
    expect(db.tasks.getTask(task.id)).toMatchObject({ status: 'dispatched', deps: '[]' })
  })

  it('refuses a self-dependency, an unknown dep and malformed JSON without writing', async () => {
    const { db, ctx } = harness.setup()
    const dependency = db.tasks.createTask({ spec: 'Dependency' })
    const task = db.tasks.createTask({ spec: 'Dependent', deps: [dependency.id] })

    for (const deps of [JSON.stringify([task.id]), '["task_missing"]', '[']) {
      await expect(
        harness.call('orchestration.taskUpdate', { id: task.id, deps }, ctx)
      ).rejects.toThrow()
    }
    expect(db.tasks.getTask(task.id)).toMatchObject({
      status: 'pending',
      deps: JSON.stringify([dependency.id])
    })
  })

  it('requires --id with --deps and refuses --deps alongside --note or --result', () => {
    harness.setup()
    const params = harness.findMethod('orchestration.taskUpdate').params

    expect(() => params?.parse({ deps: '[]' })).toThrow(/Missing --id/)
    expect(() => params?.parse({ id: 'task_x', deps: '[]', note: 'combined' })).toThrow(
      /cannot be combined with --status or --deps/
    )
    expect(() => params?.parse({ id: 'task_x', deps: '[]', result: 'orphan' })).toThrow(
      /--result requires --status/
    )
    expect(() => params?.parse({})).toThrow(/Choose --status, --deps or --note/)
  })
})
