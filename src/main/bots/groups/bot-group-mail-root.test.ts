import { describe, expect, it } from 'vitest'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import SyncDatabase from '../../sqlite/sync-database'
import { narrowGroupMailBatch } from './bot-group-peer-requests'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { importRemoteOwnedItem } from '../../runtime/orchestration/db/remote-owned/remote-owned-import'
import { adoptRemoteAttempt } from '../../runtime/orchestration/db/remote-owned/remote-placements'
import {
  openRemoteRunLink,
  remoteServerPin
} from '../../runtime/orchestration/db/remote-owned/remote-run-links'

const SESSION = 'bot-group-member-scout'
const itemMail = (id: string) => ({ id, thread_id: null, from_handle: BOT_ITEM_MAIL_SENDER })

/** A room whose member Scout has item mail `queued` on a saved line, its turn not yet run. */
function room(queued: string, db?: OrchestrationDb) {
  const store = new BotGroupStore(db ?? new SyncDatabase(':memory:'))
  const group: BotGroup = {
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [{ botId: 'bot-0', sessionId: SESSION }],
    replyMode: { kind: 'all' }
  }
  store.put(group)
  const line = store.append({
    id: `mail:${SESSION}:${queued}`,
    groupId: group.id,
    author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
    text: 'Scout read a change to its items: Ship notes',
    createdAt: 0,
    fromItems: true,
    turns: [
      {
        operationId: 'op-1',
        botId: 'bot-0',
        botName: 'Scout',
        avatar: null,
        agent: 'claude',
        sessionId: SESSION
      }
    ]
  })
  const stop = () =>
    store.put({
      ...group,
      members: [{ ...group.members[0]!, stoppedThroughSequence: line.sequence }]
    })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowing reads only the room store and orchestration database.
  const groups = {
    store,
    runtime: { parts: { orchestration: { getOrchestrationDb: () => db } } }
  } as unknown as BotGroupRuntime
  return { groups, stop }
}

describe("a room's Stop and item mail", () => {
  it('retires item mail queued before the Stop instead of redelivering it', () => {
    const { groups, stop } = room('msg_1')
    stop()
    expect(narrowGroupMailBatch(groups, SESSION, [itemMail('msg_1')])).toEqual({
      messages: [],
      ended: ['msg_1']
    })
  })

  it('admits a paired follow-up report to the request that started the worker', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { groups } = room('items', db)
      const run = db.runs.createRun({
        objective: 'work',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      })
      const server = {
        environmentId: 'env_server',
        name: 'Server',
        peerFingerprint: 'fp_server',
        homePeerFingerprint: 'fp_home',
        pairingRevision: 1
      }
      const link = openRemoteRunLink(db, run.id, server)
      const first = 'ctx_remote000001'
      const followUp = 'ctx_followup00001'
      const taskId = 'task_followup0001'
      adoptRemoteAttempt(db, link, { taskId: 'task_0123456789ab', dispatchId: first })
      groups.store.bindWorker(first, 'op-1')
      const envelope = { v: 1, homeRunId: run.id, peerRunId: 'run_peer' }
      importRemoteOwnedItem(db, remoteServerPin(server), {
        conversationId: link.conversation_id,
        sequence: 1,
        messageId: 'state-1',
        kind: 'worker_state',
        payload: JSON.stringify({
          ...envelope,
          id: 'state-1',
          dispatch: {
            id: followUp,
            taskId,
            followUpOf: first,
            status: 'dispatched',
            workerState: 'ready',
            lastFailure: null,
            agent: null
          },
          task: { status: 'dispatched', result: null },
          correctedUnobservedPrompt: false,
          removed: null
        })
      })
      importRemoteOwnedItem(db, remoteServerPin(server), {
        conversationId: link.conversation_id,
        sequence: 2,
        messageId: 'done-1',
        kind: 'worker_mail',
        payload: JSON.stringify({
          ...envelope,
          id: 'done-1',
          dispatchId: followUp,
          taskId,
          message: {
            from: 'term_remote',
            type: 'worker_done',
            subject: 'Finished follow-up',
            body: 'Done.',
            payload: null,
            priority: 'normal',
            threadId: null
          }
        })
      })
      const mail = db.inbox.getMessageById('done-1')!
      expect(narrowGroupMailBatch(groups, SESSION, [mail]).messages.map(({ id }) => id)).toEqual([
        'done-1'
      ])

      // Another link cannot claim the request by naming this link's Dispatch.
      const other = { ...server, environmentId: 'env_other', peerFingerprint: 'fp_other' }
      const otherLink = openRemoteRunLink(db, run.id, other)
      const stranger = 'ctx_stranger00001'
      importRemoteOwnedItem(db, remoteServerPin(other), {
        conversationId: otherLink.conversation_id,
        sequence: 1,
        messageId: 'state-2',
        kind: 'worker_state',
        payload: JSON.stringify({
          ...envelope,
          peerRunId: 'run_other',
          id: 'state-2',
          dispatch: {
            id: stranger,
            taskId: 'task_stranger0001',
            followUpOf: first,
            status: 'dispatched',
            workerState: 'ready',
            lastFailure: null,
            agent: null
          },
          task: { status: 'dispatched', result: null },
          correctedUnobservedPrompt: false,
          removed: null
        })
      })
      expect(groups.store.workerOperation(stranger)).toBeNull()
    } finally {
      db.close()
    }
  })

  it('delivers the notice about a member that left to its asker, until the asker is stopped', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { groups, stop } = room('items', db)
      const group = {
        id: 'room-1',
        rootRequestId: 'post-1',
        rootSequence: 1,
        sourceSessionId: SESSION,
        targetSessionId: 'bot-group-member-left'
      }
      const asked = db.botRequests.admitBotRequest({
        rootKey: 'ask',
        fromBotId: 'bot-0',
        toBotId: 'bot-1',
        purpose: 'question',
        depth: 1,
        record: JSON.stringify({ group }),
        message: { from: SESSION, to: group.targetSessionId, subject: 'Ready?', type: 'question' }
      })
      if (asked.kind !== 'sent') {
        throw new Error(`not admitted: ${asked.kind}`)
      }
      const notice = {
        id: 'notice',
        thread_id: asked.message.id,
        from_handle: group.targetSessionId,
        reply_to: asked.message.id
      }
      expect(narrowGroupMailBatch(groups, SESSION, [notice])).toEqual({
        messages: [notice],
        ended: []
      })
      stop()
      expect(narrowGroupMailBatch(groups, SESSION, [notice])).toEqual({
        messages: [],
        ended: ['notice']
      })
    } finally {
      db.close()
    }
  })

  it('still delivers item mail that arrives after the Stop', () => {
    const { groups, stop } = room('msg_1')
    stop()
    const later = itemMail('msg_12')
    expect(narrowGroupMailBatch(groups, SESSION, [later])).toEqual({ messages: [later], ended: [] })
  })
})
