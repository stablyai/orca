import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { AgentSessionRecordReader } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  adoptRemoteAttempt,
  recordRemoteStart,
  reserveRemotePlacement
} from '../../runtime/orchestration/db/remote-owned/remote-placements'
import { openRemoteRunLink } from '../../runtime/orchestration/db/remote-owned/remote-run-links'
import { dispatchItemUid, dispatchStarterBotId, lineageAncestors } from './bot-item-dispatch-facts'

// Whether a session is an agent's own chat is orchestration's own answer; here, by name.
vi.mock('../chats/bot-own-chat', () => ({
  isBotOwnChat: (record: { sessionId: string }) => record.sessionId.endsWith('-chat')
}))

const HOMES: Record<string, string> = { 'a-chat': 'folder:home-a' }
describe('remote_dispatches item facts', () => {
  it('reads origin_ref, creator, and follow-up lineage from remote_dispatches', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const runId = db.runs.createRun({
        objective: 'o',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      }).id
      const link = openRemoteRunLink(db, runId, {
        environmentId: 'env_studio',
        name: 'Mac Studio',
        peerFingerprint: 'fp_studio',
        homePeerFingerprint: 'fp_home',
        pairingRevision: 1
      })
      reserveRemotePlacement(db, {
        link,
        taskId: 'task_remote_1',
        requestKey: 'k1',
        create: { spec: 'work' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture session id matching HOMES.
        creator: { kind: 'session', orcaSessionId: 'a-chat' } as unknown as Parameters<
          typeof reserveRemotePlacement
        >[1]['creator'],
        originRef: 'bot-item:uid_remote'
      })
      recordRemoteStart(db, {
        conversationId: link.conversation_id,
        taskId: 'task_remote_1',
        dispatchId: 'ctx_r1',
        requestKey: 'k1'
      })
      adoptRemoteAttempt(db, link, {
        taskId: 'task_remote_2',
        dispatchId: 'ctx_r2',
        earlierDispatchId: 'ctx_r1',
        followUpOfDispatchId: 'ctx_r1'
      })

      expect(dispatchItemUid(db, 'ctx_r1')).toBe('uid_remote')
      expect(dispatchItemUid(db, 'ctx_r2')).toBe('uid_remote')
      expect(lineageAncestors(db, 'ctx_r2')).toEqual(['ctx_r2', 'ctx_r1'])
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these bot fields are read.
      const bots = [{ id: 'a', folderWorkspaceId: 'home-a' }] as Bot[]
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getRecord's session and home are read.
      const records = {
        getRecord: (sessionId: string) =>
          HOMES[sessionId] ? { sessionId, location: { workspaceId: HOMES[sessionId] } } : null
      } as unknown as AgentSessionRecordReader
      expect(dispatchStarterBotId(db, 'ctx_r1', bots, records)).toBe('a')
      expect(dispatchStarterBotId(db, 'ctx_r2', bots, records)).toBe('a')
    } finally {
      db.close()
    }
  })
})
