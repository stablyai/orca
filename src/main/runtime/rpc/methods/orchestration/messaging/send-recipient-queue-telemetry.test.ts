import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from '../../../../../sqlite/sync-database'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  RECIPIENT_HIGH_UNREAD_AGE_WARNING_SEC,
  RECIPIENT_QUEUE_DEPTH_WARNING_THRESHOLD,
  withRecipientQueueTelemetry
} from './send-recipient-queue-telemetry'

const CHAT_ASSIGNEE = `orca_session_id:${HOST_TEST_SESSION}`

async function setProviderTurnState(
  rig: QueuedMessageTestRig,
  id: string,
  state: 'running' | 'completed'
) {
  const journal = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
  const fence = rig.host.deps.store.getConversation(HOST_TEST_SESSION)?.currentFence ?? 1
  await journal.appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: `turn-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      ...(state === 'running' ? { state } : { state, completedAt: HOST_TEST_NOW })
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

describe('orchestration.send recipientQueue telemetry and backlog advisory warnings', () => {
  const harness = createOrchestrationRpcHarness()
  let rig: QueuedMessageTestRig | null = null

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    if (rig) {
      await rig.dispose()
      rig = null
    }
    harness.cleanup()
    vi.restoreAllMocks()
  })

  it('surfaces recipientQueue without backlog warning when idle and below thresholds', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, ctx } = harness.setup()
    const task = db.createTask({ spec: 'idle target task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

    const receipt = (await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'Status ping',
        body: 'Quick check'
      },
      ctx
    )) as {
      message: { id: string }
      recipientQueue?: {
        unreadCount: number
        highUnreadCount: number
        oldestUnreadAgeSec: number | null
        turnRunning?: boolean
      }
      warnings?: { code: string; message: string }[]
    }

    expect(receipt.message.id).toMatch(/^msg_/)
    expect(receipt.recipientQueue).toMatchObject({
      unreadCount: 1,
      highUnreadCount: 0,
      turnRunning: false
    })
    expect(receipt.recipientQueue?.oldestUnreadAgeSec).toBeTypeOf('number')
    expect(
      receipt.warnings?.some((warning) => warning.code === 'recipient_backlog_stale') ?? false
    ).toBe(false)
  })

  it('surfaces turnRunning=true and emits recipient_backlog_stale when a turn is active', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, ctx } = harness.setup()
    const task = db.createTask({ spec: 'busy target task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await setProviderTurnState(rig, working, 'running')

    const receipt = (await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'Priority update',
        body: 'Important context',
        priority: 'high'
      },
      ctx
    )) as {
      recipientQueue?: {
        unreadCount: number
        highUnreadCount: number
        oldestUnreadAgeSec: number | null
        turnRunning?: boolean
      }
      warnings?: { code: string; recipient: string; message: string }[]
    }

    expect(receipt.recipientQueue).toMatchObject({
      unreadCount: 1,
      highUnreadCount: 1,
      turnRunning: true
    })
    expect(receipt.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'recipient_backlog_stale',
          message: expect.stringContaining('an active turn is running')
        })
      ])
    )
  })

  it('emits recipient_backlog_stale when unreadCount reaches threshold or high/urgent mail is stale', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, ctx } = harness.setup()
    const task = db.createTask({ spec: 'backlogged task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

    let lastReceipt:
      | {
          recipientQueue?: {
            unreadCount: number
            highUnreadCount: number
            oldestUnreadAgeSec: number | null
          }
          warnings?: { code: string; message: string }[]
        }
      | undefined
    for (let i = 0; i < RECIPIENT_QUEUE_DEPTH_WARNING_THRESHOLD; i++) {
      lastReceipt = (await harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject: `Queued note ${i}`,
          body: 'Waiting in inbox'
        },
        ctx
      )) as typeof lastReceipt
    }

    expect(lastReceipt?.recipientQueue?.unreadCount).toBe(RECIPIENT_QUEUE_DEPTH_WARNING_THRESHOLD)
    expect(lastReceipt?.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'recipient_backlog_stale',
          message: expect.stringContaining(`${RECIPIENT_QUEUE_DEPTH_WARNING_THRESHOLD} unread`)
        })
      ])
    )

    // Verify stale high-priority unread age triggers even with fewer than 5 unread messages.
    const sqlite = (db as unknown as { db: Database.Database }).db
    sqlite.prepare('DELETE FROM messages WHERE to_handle = ?').run(`dispatch:${dispatch.id}`)
    const oldHigh = db.insertMessage({
      from: 'term_coord',
      to: `dispatch:${dispatch.id}`,
      subject: 'Old urgent request',
      body: 'Needs attention',
      priority: 'urgent'
    })
    sqlite
      .prepare(
        `UPDATE messages SET created_at = datetime('now', '-${RECIPIENT_HIGH_UNREAD_AGE_WARNING_SEC + 60} seconds') WHERE id = ?`
      )
      .run(oldHigh.id)

    const staleReceipt = (await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'Follow-up',
        body: 'Checking queue age'
      },
      ctx
    )) as typeof lastReceipt

    expect(staleReceipt?.recipientQueue?.unreadCount).toBe(2)
    expect(staleReceipt?.recipientQueue?.highUnreadCount).toBe(1)
    expect(staleReceipt?.recipientQueue?.oldestUnreadAgeSec).toBeGreaterThanOrEqual(
      RECIPIENT_HIGH_UNREAD_AGE_WARNING_SEC + 55
    )
    expect(staleReceipt?.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'recipient_backlog_stale',
          message: expect.stringContaining('oldest high/urgent unread is')
        })
      ])
    )
  })

  it('includes --chat <id> and --chat new guidance for busy bot recipients without failing on host errors', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db } = harness.setup()

    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await setProviderTurnState(rig, working, 'running')

    db.insertMessage({
      from: 'sender_worker',
      to: CHAT_ASSIGNEE,
      subject: 'Bot request',
      body: 'Handle request',
      priority: 'high'
    })

    const enriched = await withRecipientQueueTelemetry(
      { message: { id: 'msg_bot_1', to_handle: CHAT_ASSIGNEE } },
      db,
      CHAT_ASSIGNEE,
      { botRecipient: true }
    )
    expect(enriched).toMatchObject({
      recipientQueue: {
        unreadCount: 1,
        highUnreadCount: 1,
        turnRunning: true
      },
      warnings: [
        expect.objectContaining({
          code: 'recipient_backlog_stale',
          message: expect.stringMatching(/--chat <id>.*--chat new/)
        })
      ]
    })

    // Non-blocking: host errors must still return DB queue summary without throwing.
    vi.spyOn(rig.host, 'currentWorkAtRest').mockRejectedValueOnce(new Error('host unavailable'))
    const fallback = await withRecipientQueueTelemetry(
      { message: { id: 'msg_bot_2', to_handle: CHAT_ASSIGNEE } },
      db,
      CHAT_ASSIGNEE,
      { botRecipient: true }
    )
    expect(fallback).toMatchObject({
      recipientQueue: {
        unreadCount: 1,
        highUnreadCount: 1
      }
    })
  })
})
