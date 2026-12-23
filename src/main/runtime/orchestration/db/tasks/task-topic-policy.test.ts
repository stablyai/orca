import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

describe('task topic policy persistence', () => {
  let db: OrchestrationDb | undefined
  let tempDir: string | undefined

  afterEach(() => {
    db?.close()
    db = undefined
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
      tempDir = undefined
    }
  })

  it('stores and replaces one publish/subscribe policy per task', () => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'topic routing',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:leaf_coord'
    })
    const task = db.createTask({ runId: run.id, spec: 'producer and reviewer' })

    db.setTaskTopicPolicy({
      taskId: task.id,
      runId: run.id,
      publishes: ['findings', 'summary'],
      subscribes: ['review']
    })

    expect(db.getTaskTopicPolicy(task.id)).toEqual({
      taskId: task.id,
      runId: run.id,
      publishes: ['findings', 'summary'],
      subscribes: ['review']
    })
    expect(db.taskPublishesTopic(task.id, 'findings')).toBe(true)
    expect(db.taskPublishesTopic(task.id, 'review')).toBe(false)
    expect(db.listTopicSubscriberTaskIds(run.id, 'review')).toEqual([task.id])

    db.setTaskTopicPolicy({
      taskId: task.id,
      runId: run.id,
      publishes: [],
      subscribes: ['summary']
    })

    expect(db.taskPublishesTopic(task.id, 'findings')).toBe(false)
    expect(db.listTopicSubscriberTaskIds(run.id, 'review')).toEqual([])
    expect(db.listTopicSubscriberTaskIds(run.id, 'summary')).toEqual([task.id])
  })

  it('refuses storing a topic policy for a task owned by another Run', () => {
    db = new OrchestrationDb(':memory:')
    const runA = db.createRun({
      objective: 'run A',
      coordinatorHandle: 'term_a',
      coordinatorPaneKey: 'tab_a:leaf_a'
    })
    const runB = db.createRun({
      objective: 'run B',
      coordinatorHandle: 'term_b',
      coordinatorPaneKey: 'tab_b:leaf_b'
    })
    const task = db.createTask({ runId: runA.id, spec: 'owned by run A' })

    expect(() =>
      db!.setTaskTopicPolicy({
        taskId: task.id,
        runId: runB.id,
        publishes: ['findings'],
        subscribes: []
      })
    ).toThrow(/must belong to run/)
    expect(db.getTaskTopicPolicy(task.id)).toBeUndefined()
  })

  it('installs topic cleanup when an existing database predates the policy table', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-topic-policy-upgrade-'))
    const dbPath = join(tempDir, 'orchestration.sqlite')
    db = new OrchestrationDb(dbPath)
    db.db.exec('DROP TRIGGER trg_tasks_delete_topic_policy; DROP TABLE task_topic_policies;')
    db.close()
    db = new OrchestrationDb(dbPath)

    const run = db.createRun({
      objective: 'topic upgrade',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:leaf_coord'
    })
    const task = db.createTask({ runId: run.id, spec: 'upgraded task' })
    db.setTaskTopicPolicy({
      taskId: task.id,
      runId: run.id,
      publishes: ['findings'],
      subscribes: ['review']
    })

    db.db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id)

    expect(db.getTaskTopicPolicy(task.id)).toBeUndefined()
  })

  it('removes policy state when tasks are deleted or reset', () => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'topic cleanup',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:leaf_coord'
    })
    const taskA = db.createTask({ runId: run.id, spec: 'deleted task' })
    const taskB = db.createTask({ runId: run.id, spec: 'reset task' })
    db.setTaskTopicPolicy({
      taskId: taskA.id,
      runId: run.id,
      publishes: ['findings'],
      subscribes: ['review']
    })
    db.setTaskTopicPolicy({
      taskId: taskB.id,
      runId: run.id,
      publishes: ['review'],
      subscribes: ['findings']
    })

    db.db.prepare('DELETE FROM tasks WHERE id = ?').run(taskA.id)
    expect(db.getTaskTopicPolicy(taskA.id)).toBeUndefined()
    expect(db.getTaskTopicPolicy(taskB.id)?.publishes).toEqual(['review'])

    db.resetTasks()
    expect(db.getTaskTopicPolicy(taskB.id)).toBeUndefined()
  })
})
