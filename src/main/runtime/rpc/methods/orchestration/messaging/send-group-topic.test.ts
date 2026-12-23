import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const PUBLISHER_PANE = 'tab_pub:11111111-1111-4111-8111-111111111111'
const SUBSCRIBER_PANE = 'tab_sub:22222222-2222-4222-8222-222222222222'
const OTHER_PANE = 'tab_other:33333333-3333-4333-8333-333333333333'
const NESTED_PANE = 'tab_nested:44444444-4444-4444-8444-444444444444'

describe('orchestration.send @topic:<name> routing and authorization', () => {
  const h = createOrchestrationRpcHarness()
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let ctx: RpcContext
  let activeRunId: string

  function setup(): void {
    const state = h.setup()
    db = state.db
    runtime = state.runtime
    ctx = state.ctx
    activeRunId = state.activeRunId!
    const panes: Record<string, string> = {
      term_coord: h.coordinatorPaneKey,
      term_publisher: PUBLISHER_PANE,
      term_subscriber: SUBSCRIBER_PANE,
      term_other: OTHER_PANE,
      term_nested: NESTED_PANE
    }
    const handleByPane = new Map(Object.entries(panes).map(([handle, pane]) => [pane, handle]))
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) => panes[handle] ?? null)
    vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockImplementation(
      (paneKey) => handleByPane.get(paneKey) ?? null
    )
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
  }

  afterEach(() => {
    h.cleanup()
  })

  async function send(params: Record<string, unknown>, callCtx: RpcContext = ctx) {
    return h.call('orchestration.send', params, callCtx)
  }

  it('fans out a topic only to subscribed live Dispatches in the sender Run without terminal discovery', async () => {
    setup()
    const listTerminals = vi.spyOn(runtime, 'listTerminals')
    const publisherTask = db.createTask({ runId: activeRunId, spec: 'publish findings' })
    createRootDispatch(db, publisherTask.id, 'term_publisher', PUBLISHER_PANE)
    const subscriberTask = db.createTask({ runId: activeRunId, spec: 'consume findings' })
    const subscriberDispatch = createRootDispatch(
      db,
      subscriberTask.id,
      'term_subscriber',
      SUBSCRIBER_PANE
    )
    const otherTask = db.createTask({ runId: activeRunId, spec: 'unrelated worker' })
    createRootDispatch(db, otherTask.id, 'term_other', OTHER_PANE)
    db.setTaskTopicPolicy({
      taskId: publisherTask.id,
      runId: activeRunId,
      publishes: ['findings'],
      subscribes: []
    })
    db.setTaskTopicPolicy({
      taskId: subscriberTask.id,
      runId: activeRunId,
      publishes: [],
      subscribes: ['findings']
    })

    const result = await send({
      from: 'term_publisher',
      to: '@topic:findings',
      subject: 'findings',
      body: 'candidate A wins'
    })

    expect(listTerminals).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      messages: [{ to_handle: `dispatch:${subscriberDispatch.id}` }],
      recipients: 1
    })
  })

  it('rejects topic publication from an active Dispatch without the publisher grant', async () => {
    setup()
    const workerTask = db.createTask({ runId: activeRunId, spec: 'worker' })
    createRootDispatch(db, workerTask.id, 'term_other', OTHER_PANE)
    db.setTaskTopicPolicy({
      taskId: workerTask.id,
      runId: activeRunId,
      publishes: [],
      subscribes: ['findings']
    })

    await expect(
      send({
        from: 'term_other',
        to: '@topic:findings',
        subject: 'not allowed'
      })
    ).rejects.toMatchObject({ code: 'topic_publish_not_allowed' })
    expect(db.getInbox(100)).toHaveLength(0)
  })

  it('rejects topic publication from a coordinator with no active Dispatch', async () => {
    setup()
    const subscriberTask = db.createTask({ runId: activeRunId, spec: 'consume findings' })
    createRootDispatch(db, subscriberTask.id, 'term_subscriber', SUBSCRIBER_PANE)
    db.setTaskTopicPolicy({
      taskId: subscriberTask.id,
      runId: activeRunId,
      publishes: [],
      subscribes: ['findings']
    })

    await expect(
      send({
        from: 'term_coord',
        to: '@topic:findings',
        subject: 'coordinator cannot publish without an active publisher Dispatch'
      })
    ).rejects.toMatchObject({ code: 'topic_publish_not_allowed' })
    expect(db.getInbox(100)).toHaveLength(0)
  })

  it('rejects topic publication from a nested coordinator whose active Dispatch belongs to its parent Run', async () => {
    setup()
    const parentTask = db.createTask({ runId: activeRunId, spec: 'nested lead in parent Run' })
    createRootDispatch(db, parentTask.id, 'term_nested', NESTED_PANE)
    db.setTaskTopicPolicy({
      taskId: parentTask.id,
      runId: activeRunId,
      publishes: ['findings'],
      subscribes: []
    })
    const childRun = db.createRun({
      objective: 'child Run',
      coordinatorHandle: 'term_nested',
      coordinatorPaneKey: NESTED_PANE
    })
    const childSubTask = db.createTask({ runId: childRun.id, spec: 'child subscriber' })
    createRootDispatch(db, childSubTask.id, 'term_subscriber', SUBSCRIBER_PANE)
    db.setTaskTopicPolicy({
      taskId: childSubTask.id,
      runId: childRun.id,
      publishes: [],
      subscribes: ['findings']
    })

    await expect(
      send({
        from: 'term_nested',
        to: '@topic:findings',
        subject: 'cross-run publish from parent Dispatch into child Run'
      })
    ).rejects.toMatchObject({ code: 'topic_publish_not_allowed' })
    expect(db.getInbox(100)).toHaveLength(0)
  })

  it('routes parent-Run topic mail to a subscribed nested coordinator child-Run mailbox', async () => {
    setup()
    const publisherTask = db.createTask({ runId: activeRunId, spec: 'publish findings' })
    createRootDispatch(db, publisherTask.id, 'term_publisher', PUBLISHER_PANE)
    db.setTaskTopicPolicy({
      taskId: publisherTask.id,
      runId: activeRunId,
      publishes: ['findings'],
      subscribes: []
    })
    const nestedTask = db.createTask({ runId: activeRunId, spec: 'nested subscriber' })
    createRootDispatch(db, nestedTask.id, 'term_nested', NESTED_PANE)
    db.setTaskTopicPolicy({
      taskId: nestedTask.id,
      runId: activeRunId,
      publishes: [],
      subscribes: ['findings']
    })
    const childRun = db.createRun({
      objective: 'child Run',
      coordinatorHandle: 'term_nested',
      coordinatorPaneKey: NESTED_PANE
    })

    const result = await send({
      from: 'term_publisher',
      to: '@topic:findings',
      subject: 'parent finding',
      body: 'deliver to nested coordinator mailbox'
    })

    expect(result).toMatchObject({
      messages: [{ to_handle: `run:${childRun.id}`, run_id: childRun.id }],
      recipients: 1
    })
  })

  it('re-checks publisher authorization during final candidate selection after revocation', async () => {
    setup()
    const publisherTask = db.createTask({ runId: activeRunId, spec: 'publish findings' })
    createRootDispatch(db, publisherTask.id, 'term_publisher', PUBLISHER_PANE)
    const subscriberTask = db.createTask({ runId: activeRunId, spec: 'consume findings' })
    createRootDispatch(db, subscriberTask.id, 'term_subscriber', SUBSCRIBER_PANE)
    db.setTaskTopicPolicy({
      taskId: publisherTask.id,
      runId: activeRunId,
      publishes: ['findings'],
      subscribes: []
    })
    db.setTaskTopicPolicy({
      taskId: subscriberTask.id,
      runId: activeRunId,
      publishes: [],
      subscribes: ['findings']
    })

    // Simulate a policy revocation taking effect right as final candidate selection runs.
    const revokingCtx: RpcContext = {
      ...ctx,
      revalidateLegacyCoordinator: () => {
        db.setTaskTopicPolicy({
          taskId: publisherTask.id,
          runId: activeRunId,
          publishes: [],
          subscribes: []
        })
        return activeRunId
      }
    }

    await expect(
      send(
        {
          from: 'term_publisher',
          to: '@topic:findings',
          subject: 'stale grant'
        },
        revokingCtx
      )
    ).rejects.toMatchObject({ code: 'topic_publish_not_allowed' })
    expect(db.getInbox(100)).toHaveLength(0)
  })

  it('rejects malformed @topic addresses with invalid_argument before inserting mail', async () => {
    setup()
    const workerTask = db.createTask({ runId: activeRunId, spec: 'worker' })
    createRootDispatch(db, workerTask.id, 'term_publisher', PUBLISHER_PANE)

    await expect(
      send({
        from: 'term_publisher',
        to: '@topic:BadCase',
        subject: 'bad topic'
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(db.getInbox(100)).toHaveLength(0)
  })
})
