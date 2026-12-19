import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  dispatchItemUid,
  dispatchStarterBotId,
  lineageAncestors,
  linksOutsideLinkedChains
} from './bot-item-dispatch-facts'
import { OrchestrationDb as RealOrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { openRemoteRunLink } from '../runtime/orchestration/db/remote-owned/remote-run-links'
import {
  adoptRemoteAttempt,
  recordRemoteStart,
  reserveRemotePlacement
} from '../runtime/orchestration/db/remote-owned/remote-placements'

// Whether a session is an agent's own chat is orchestration's own answer; here, by name.
vi.mock('./bot-own-chat', () => ({
  isBotOwnChat: (record: { sessionId: string }) => record.sessionId.endsWith('-chat')
}))

const HOMES: Record<string, string> = {
  'a-chat': 'folder:home-a',
  'b-chat': 'folder:home-b',
  'worker-in-b-home': 'folder:home-b'
}

describe('dispatchStarterBotId', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these bot fields are read.
  const bots = [
    { id: 'a', folderWorkspaceId: 'home-a' },
    { id: 'b', folderWorkspaceId: 'home-b' }
  ] as Bot[]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the dispatch's creator is read.
  const db = {
    getDispatchContextById: (id: string) => ({ creator_orca_session_id: id.slice(4) })
  } as unknown as OrchestrationDb
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getRecord's session and home are read.
  const records = {
    getRecord: (sessionId: string) =>
      HOMES[sessionId] ? { sessionId, location: { workspaceId: HOMES[sessionId] } } : null
  } as unknown as AgentSessionRecordReader
  const starter = (creator: string, from: AgentSessionRecordReader | null = records) =>
    dispatchStarterBotId(db, `ctx_${creator}`, bots, from)

  it('credits the agent whose own chat started the worker', () => {
    expect(starter('a-chat')).toBe('a')
    expect(starter('b-chat')).toBe('b')
  })

  it('credits nobody for a worker running in an agent’s home, or an unknown starter', () => {
    expect(starter('worker-in-b-home')).toBeNull()
    expect(starter('gone-chat')).toBeNull()
    expect(starter('a-chat', null)).toBeNull()
  })
})

describe('linksOutsideLinkedChains', () => {
  // ctx_b follows up ctx_a; ctx_c starts its own chain.
  const followUpOf: Record<string, string> = { ctx_b: 'ctx_a' }
  const getDispatchContextById = vi.fn((id: string) => ({
    follow_up_of_dispatch_id: followUpOf[id] ?? null
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only follow-up ids are read.
  const db = { getDispatchContextById } as unknown as OrchestrationDb
  const held = [{ kind: 'dispatch' as const, ref: 'ctx_a' }]

  it('reads no worker history when nothing added is a worker', () => {
    getDispatchContextById.mockClear()
    const links = [{ kind: 'automation' as const, ref: 'new' }]
    expect(linksOutsideLinkedChains(db, held, links)).toEqual(links)
    expect(getDispatchContextById).not.toHaveBeenCalled()
  })

  it('drops a worker on a chain the item already links', () => {
    const b = { kind: 'dispatch' as const, ref: 'ctx_b' }
    const c = { kind: 'dispatch' as const, ref: 'ctx_c' }
    expect(linksOutsideLinkedChains(db, held, [b, c])).toEqual([c])
  })
})

describe('remote_dispatches item facts', () => {
  it('reads origin_ref, creator, and follow-up lineage from remote_dispatches', () => {
    const db = new RealOrchestrationDb(':memory:')
    try {
      const runId = db.createRun({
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
