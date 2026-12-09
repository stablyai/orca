import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  dispatchStarterBotId,
  linksOutsideLinkedChains,
  workerStarterBotId
} from './bot-item-dispatch-facts'

// A /clear successor is addressed by its lineage root, which is what Dispatch rows store.
vi.mock('../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id', () => ({
  canonicalOrcaSessionId: (sessionId: string) =>
    sessionId === SUCCESSOR_ID ? WORKER_ID : sessionId
}))
// Whether a session is an agent's own chat is orchestration's own answer; here, by name.
vi.mock('./bot-own-chat', () => ({
  isBotOwnChat: (record: { sessionId: string }) => record.sessionId.endsWith('-chat'),
  isStructuredWorkerSession: (sessionId: string) =>
    sessionId === WORKER_ID || sessionId === SUCCESSOR_ID
}))
const WORKER_ID = '11111111-1111-4111-8111-111111111111'
const SUCCESSOR_ID = '33333333-3333-4333-8333-333333333333'
const PLAIN_CHAT_ID = '22222222-2222-4222-8222-222222222222'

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
    getDispatchContextById: (id: string) => ({
      creator_orca_session_id: id.slice(4)
    })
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

describe('workerStarterBotId', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these bot fields are read.
  const bots = [{ id: 'a', folderWorkspaceId: 'home-a' }] as Bot[]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these db reads are made.
  const db = {
    getDispatchIdForAssigneeSession: () => null,
    getLatestWorkerDispatchIdForWorktree: () => 'ctx_a-chat',
    getDispatchContextById: (id: string) => ({
      creator_orca_session_id: id.slice(4)
    })
  } as unknown as OrchestrationDb
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getRecord's session and home are read.
  const records = {
    getRecord: (sessionId: string) => ({
      sessionId,
      location: { workspaceId: 'folder:home-a' }
    })
  } as unknown as AgentSessionRecordReader
  const inWorkspace = (sessionId: string) => ({
    sessionId,
    location: { workspaceId: 'ws-1' }
  })

  it('gives a structured worker its starter’s bot', () => {
    expect(workerStarterBotId(db, inWorkspace(WORKER_ID), bots, records)).toBe('a')
  })

  it('refuses a worker with no Dispatch row yet while a bot pins an account, and not otherwise', () => {
    const noRow = {
      ...db,
      getLatestWorkerDispatchIdForWorktree: () => null
    } as unknown as OrchestrationDb
    const pinned = [{ id: 'a', folderWorkspaceId: 'home-a', account: 'work@example.com' }] as Bot[]
    expect(() => workerStarterBotId(noRow, inWorkspace(WORKER_ID), pinned, records)).toThrow(
      /not recorded yet/
    )
    expect(workerStarterBotId(noRow, inWorkspace(WORKER_ID), bots, records)).toBeNull()
  })

  it('uses the worker’s own Dispatch, not a later one another bot recorded in the workspace', () => {
    const shared = {
      ...db,
      getDispatchIdForAssigneeSession: () => 'ctx_a-chat',
      getLatestWorkerDispatchIdForWorktree: () => 'ctx_b-chat'
    } as unknown as OrchestrationDb
    expect(workerStarterBotId(shared, inWorkspace(WORKER_ID), bots, records)).toBe('a')
  })

  it('looks a /clear successor up by its lineage root, not the newest Dispatch in the workspace', () => {
    const byRoot = {
      ...db,
      getDispatchIdForAssigneeSession: (session: string) =>
        session === WORKER_ID ? 'ctx_a-chat' : null,
      getLatestWorkerDispatchIdForWorktree: () => 'ctx_b-chat'
    } as unknown as OrchestrationDb
    expect(workerStarterBotId(byRoot, inWorkspace(SUCCESSOR_ID), bots, records)).toBe('a')
  })

  it('gives a plain chat in the same workspace no starter', () => {
    expect(workerStarterBotId(db, inWorkspace(PLAIN_CHAT_ID), bots, records)).toBeNull()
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
