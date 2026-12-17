import { dispatchItemLinkRefs } from '../runtime/orchestration/db/dispatch-context/dispatch-item-link-refs'
import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { createRootDispatch } from '../runtime/orchestration/db/root-dispatch-test-fixture'
import { dispatchStarterBotId, linksOutsideLinkedChains } from './bot-item-dispatch-facts'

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

  it('credits nobody for a worker running in an agent閳ユ獨 home, or an unknown starter', () => {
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

it('finds the original item link from a long dispatch chain and terminates on a cycle', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const ids: string[] = []
    const setParent = db.db.prepare(
      'UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?'
    )
    for (let i = 0; i <= 100; i++) {
      const task = db.createTask({ runId: 'run_legacy_local', spec: 'Linked worker' })
      const dispatch = createRootDispatch(db, task.id, `worker-${i}`)
      const parent = ids.at(-1)
      if (parent) {
        setParent.run(parent, dispatch.id)
      }
      ids.push(dispatch.id)
    }
    const latest = ids[100]!
    expect(new Set(dispatchItemLinkRefs(db, latest))).toEqual(new Set(ids))
    setParent.run(latest, ids[0]!)
    expect(new Set(dispatchItemLinkRefs(db, latest))).toEqual(new Set(ids))
  } finally {
    db.close()
  }
})

it('matches a transferred terminal only for links whose worker moved with it', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const start = (name: string) => {
      const task = db.createTask({ runId: 'run_legacy_local', spec: name })
      return createRootDispatch(db, task.id, name).id
    }
    const first = start('first')
    const second = start('second')
    const current = start('current')
    const resource = db.db.prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, terminal_handle)
       VALUES (?, ?, ?, ?, ?)`
    )
    resource.run('shared', first, current, JSON.stringify([first, second]), 'term_shared')
    resource.run('replacement', first, first, '[]', 'term_replacement')
    expect(new Set(dispatchItemLinkRefs(db, current))).toEqual(new Set([second, current]))
  } finally {
    db.close()
  }
})
