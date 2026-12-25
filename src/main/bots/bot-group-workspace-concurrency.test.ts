import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  setWorkspace,
  authorizeWorkspace,
  readWorkspace,
  type WorkspaceTarget
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import { installWorkspaceHost, workspaceExecution } from './bot-workspace-execution'
import { resumeWorkspace } from './bot-workspace-resume'
import { workspaceReceipt } from './workspace-receipt'
import { room, setup } from './bot-group-recovery.test-fixture'
import { makeTestBot } from './bot.test-fixture'
import { simulatedExits } from './workspace-stop.test-fixture'

const hostMock = vi.hoisted(() => vi.fn())
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: hostMock
}))

const resumeHostMocks = vi.hoisted(() => ({
  authorityOf: vi.fn(),
  checkExisting: vi.fn()
}))
vi.mock('./bot-group-workspace-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  authorityOf: (...args: unknown[]) => resumeHostMocks.authorityOf(...args),
  checkExisting: (...args: unknown[]) => resumeHostMocks.checkExisting(...args)
}))

const deliverResumeMock = vi.hoisted(() => vi.fn())
vi.mock('./bot-group-delivery', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  deliverApprovedResume: (...args: unknown[]) => deliverResumeMock(...args)
}))

function stressFixture() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-conc-')))
  const dbPath = join(dir, 'stress.db')
  let db = new OrchestrationDb(dbPath)
  onTestFinished(() => {
    try {
      db.close()
    } catch {
      /* closed */
    }
    rmSync(dir, { recursive: true, force: true })
  })
  const bots = ['Rose', 'Oak'].map((id) => makeTestBot({ id, folderWorkspaceId: id }))
  const makeGroups = () =>
    setup({
      bots: { enabled: () => true, assertEnabled: () => {}, list: () => bots },
      getOrchestrationDb: () => db,
      getExistingOrchestrationDbForReceipts: () => db
    }).groups
  let groups = makeGroups()
  const groupId = randomUUID()
  const group = {
    ...room(groupId),
    members: bots.map((b) => ({ botId: b.id, sessionId: `bot-group-member-${groupId}-${b.id}` }))
  }
  groups.store.put(group)
  const serviceId = randomUUID()
  const dirA = join(dir, 'alpha', 'same')
  const dirB = join(dir, 'beta', 'same')
  mkdirSync(dirA, { recursive: true })
  mkdirSync(dirB, { recursive: true })
  const folderA = `folder:${randomUUID()}`
  const folderB = `folder:${randomUUID()}`
  const targets = new Map([
    [folderA, dirA],
    [folderB, dirB]
  ])
  const authority = {
    serviceId,
    canExecute: () => true,
    canManage: () => true,
    allowWorker: () => true,
    botHome: (botId: string) => ({ workspaceId: `folder:${botId}`, agent: 'codex' }),
    resolve: (t: WorkspaceTarget) => ({
      path: targets.get(t.id)!,
      visible: true,
      local: true,
      isHome: false
    })
  }
  installWorkspaceHost(db, authority)
  resumeHostMocks.authorityOf.mockResolvedValue(authority)
  resumeHostMocks.checkExisting.mockResolvedValue(undefined)

  const exits = simulatedExits()
  const live = new Set<string>()
  const refused = new Set<string>()
  const queued = new Map<
    string,
    { state: string; body: Record<string, unknown>; messageId: string }[]
  >()
  const records = new Map<
    string,
    { provider: string; permissionMode: string; lease: { runtimeFence: number } }
  >()
  hostMock.mockResolvedValue({
    serialize: exits.serialize,
    reads: {
      workspaceStopChild: (id: string) => (live.has(id) ? exits.child(id) : undefined),
      workspaceEndedChild: () => undefined,
      hasLiveChild: (id: string) => live.has(id),
      agentStarting: () => false
    },
    hasChildWorkOpen: (id: string) => live.has(id),
    deps: {
      store: {
        getConversation: (s: string) => records.has(s),
        deletedChats: { hasSession: () => false },
        isSessionUnreadable: () => false,
        getRecord: (s: string) => records.get(s),
        requireWritableRecord: (s: string) => records.get(s)!
      }
    },
    cancel: async (
      _caller: unknown,
      { envelope }: { envelope: { sessionId: string; clientOperationId: string } }
    ) => {
      if (refused.has(envelope.sessionId)) {
        return { ok: false }
      }
      exits.observe(envelope.sessionId, envelope.clientOperationId)
      live.delete(envelope.sessionId)
      return { ok: true, value: { cancelled: true } }
    },
    conversation: async (s: string) => ({
      journal: {
        queuedMessages: {
          list: async () => [...(queued.get(s) ?? [])],
          returnStopped: async (ids: string[]) => {
            queued.set(
              s,
              (queued.get(s) ?? []).map((c) =>
                ids.includes(c.messageId) ? { ...c, state: 'stopped' } : c
              )
            )
          },
          withdraw: async (ids: string[]) => {
            queued.set(
              s,
              (queued.get(s) ?? []).map((c) =>
                ids.includes(c.messageId) ? { ...c, state: 'withdrawn' } : c
              )
            )
          }
        }
      }
    })
  })
  const reopen = () => {
    db.close()
    db = new OrchestrationDb(dbPath)
    groups = makeGroups()
    installWorkspaceHost(db, authority)
    return { db, groups }
  }
  return {
    get db() {
      return db
    },
    get groups() {
      return groups
    },
    group,
    groupId,
    serviceId,
    folderA,
    folderB,
    dirA,
    dirB,
    authority,
    live,
    refused,
    queued,
    records,
    reopen
  }
}

it('concurrent double approval executes at most once', async () => {
  const h = stressFixture()
  const { finishSeatRestriction } = await import('./workspace-seat-restriction')
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const rose = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
  })
  const sid = d41.turns[0].sessionId
  h.records.set(sid, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid)
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    1,
    [rose.sessionId],
    async (ticket) => {
      await finishSeatRestriction(h.groups, h.groupId, ticket)
    }
  )
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    2,
    []
  )
  const offer = await resumeWorkspace(h.groups, {
    groupId: h.groupId,
    rootId: 'D41',
    operationId: 'D41Rose'
  })
  let writes = 0
  deliverResumeMock.mockImplementation(async () => {
    writes++
    return true
  })
  const settled = await Promise.allSettled([
    resumeWorkspace(h.groups, {
      groupId: h.groupId,
      rootId: 'D41',
      operationId: 'D41Rose',
      approval: offer.approval
    }),
    resumeWorkspace(h.groups, {
      groupId: h.groupId,
      rootId: 'D41',
      operationId: 'D41Rose',
      approval: offer.approval
    })
  ])
  expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(settled.filter((r) => r.status === 'rejected')).toHaveLength(1)
  expect(writes).toBe(1)
})

it('mid-way crash after consumption preserves consumed CAS across reopen with zero duplicate execution', async () => {
  const h = stressFixture()
  const { finishSeatRestriction } = await import('./workspace-seat-restriction')
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const rose = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
  })
  const sid = d41.turns[0].sessionId
  const f = join(h.dirA, 'crash.txt')
  writeFileSync(f, 'init|')
  h.records.set(sid, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid)
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    1,
    [rose.sessionId],
    async (ticket) => {
      await finishSeatRestriction(h.groups, h.groupId, ticket)
    }
  )
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    2,
    []
  )
  const offer = await resumeWorkspace(h.groups, {
    groupId: h.groupId,
    rootId: 'D41',
    operationId: 'D41Rose'
  })
  deliverResumeMock.mockImplementationOnce(async () => {
    writeFileSync(f, `${readFileSync(f, 'utf8')}once|`)
    throw new Error('simulated-crash-mid-delivery')
  })
  await expect(
    resumeWorkspace(h.groups, {
      groupId: h.groupId,
      rootId: 'D41',
      operationId: 'D41Rose',
      approval: offer.approval
    })
  ).rejects.toThrow('simulated-crash-mid-delivery')
  const reopened = h.reopen()
  await expect(
    resumeWorkspace(reopened.groups, {
      groupId: h.groupId,
      rootId: 'D41',
      operationId: 'D41Rose',
      approval: offer.approval
    })
  ).rejects.toThrow()
  await expect(
    resumeWorkspace(reopened.groups, { groupId: h.groupId, rootId: 'D41', operationId: 'D41Rose' })
  ).rejects.toThrow()
  expect(readFileSync(f, 'utf8')).toBe('init|once|')
})

it('grandchild 2/3 refusal stays locked across reopen and unlocks only after subsequent per-instance recheck confirms exit', async () => {
  const h = stressFixture()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const mod = (await import('./workspace-seat-restriction')) as Record<string, unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const finishSeatRestriction = mod.finishSeatRestriction as (
    g: unknown,
    id: string,
    t: string
  ) => Promise<void>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const recheckSeatRestriction = mod.recheckSeatRestriction as (
    g: unknown,
    id: string,
    t?: string
  ) => Promise<{ unlocked: boolean }>
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const rose = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
  })
  const sid = d41.turns[0].sessionId
  const child = `bot-workspace-worker-${randomUUID()}`
  const grand = `bot-workspace-worker-${randomUUID()}`
  h.db.bindBotGroupWorker('dc', 'D41Rose')
  h.db.bindBotGroupWorker('dg', 'D41Rose')
  h.db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)').run(child, sid, 'dc')
  h.db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)').run(grand, child, 'dg')
  for (const s of [sid, child, grand]) {
    h.records.set(s, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
    h.live.add(s)
  }
  h.refused.add(grand)
  let savedTicket = ''
  await expect(
    setWorkspace(
      h.groups,
      h.authority,
      h.groupId,
      { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
      1,
      [rose.sessionId],
      async (ticket) => {
        savedTicket = ticket
        await finishSeatRestriction(h.groups, h.groupId, ticket)
      }
    )
  ).rejects.toThrow()
  const reopened = h.reopen()
  expect(
    reopened.db.db
      .prepare(
        'SELECT count(*) AS n FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=1'
      )
      .get(savedTicket)?.n
  ).toBe(2)
  h.refused.delete(grand)
  expect(typeof recheckSeatRestriction).toBe('function')
  const res = await recheckSeatRestriction(reopened.groups, h.groupId, savedTicket)
  expect(res.unlocked).toBe(true)
  expect(
    reopened.db.db
      .prepare(
        'SELECT count(*) AS n FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=1'
      )
      .get(savedTicket)?.n
  ).toBe(3)
})

it('manual Stop overlapping with seat restriction permanently forbids resume even after write permission restored', async () => {
  const h = stressFixture()
  const { finishSeatRestriction } = await import('./workspace-seat-restriction')
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const rose = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
  })
  const sid = d41.turns[0].sessionId
  h.records.set(sid, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid)
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    1,
    [rose.sessionId],
    async (ticket) => {
      // Manual Stop overlaps during restriction
      h.groups.store.put({
        ...h.group,
        members: [{ ...rose, stoppedThroughSequence: d41.sequence }, h.group.members[1]]
      })
      await finishSeatRestriction(h.groups, h.groupId, ticket)
    }
  )
  // Restore write permission
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    2,
    []
  )
  await expect(
    resumeWorkspace(h.groups, { groupId: h.groupId, rootId: 'D41', operationId: 'D41Rose' })
  ).rejects.toThrow()
})

it('lost delivery acknowledgement redelivery reconciles once with zero duplicate writes or lines', async () => {
  const h = stressFixture()
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const rose = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
  })
  const r1 = workspaceReceipt(h.groups, d41, d41.turns[0], 'turn-1', 'final answer')!
  expect(r1.admit()).toBe(true)
  // Message reply stored in group, but ack lost before confirm()
  h.groups.store.update({ ...d41, turns: d41.turns.map((t) => ({ ...t, reply: 'final answer' })) })
  // Redelivery attempt reconciles pending -> stored and refuses duplicate execution
  const duplicateReceipt = workspaceReceipt(h.groups, d41, d41.turns[0], 'turn-1', 'final answer')!
  expect(duplicateReceipt.admit()).toBe(false)
  expect(
    h.db.db.prepare('SELECT status FROM bot_workspace_receipts WHERE operation=?').get('D41Rose')
      ?.status
  ).toBe('stored')
  expect(
    h.db.db
      .prepare('SELECT count(*) AS n FROM bot_workspace_receipts WHERE operation=?')
      .get('D41Rose')?.n
  ).toBe(1)
})

it('rapid back-and-forth switching between same-name directories pins old tasks to original directory and enforces CAS', async () => {
  const h = stressFixture()
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const rose = h.group.members[0]
  const p1 = h.groups.store.append({
    id: 'P1',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'on alpha/same',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op1' }]
  })
  // Switch A -> B -> A -> B
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderB },
    1
  )
  const p2 = h.groups.store.append({
    id: 'P2',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'on beta/same',
    createdAt: 2,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op2' }]
  })
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    2
  )
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderB },
    3
  )
  // Stale CAS must reject
  await expect(
    setWorkspace(
      h.groups,
      h.authority,
      h.groupId,
      { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
      2
    )
  ).rejects.toThrow('conflict')
  expect(workspaceExecution(h.db, p1.turns[0].sessionId).route.target.path).toBe(h.dirA)
  expect(workspaceExecution(h.db, p2.turns[0].sessionId).route.target.path).toBe(h.dirB)
  expect(readWorkspace(h.db, h.groupId).target?.path).toBe(h.dirB)
})

it('replaying old pre-restriction ticket and consumed fresh ticket both fail permanently across reopen', async () => {
  const h = stressFixture()
  const { finishSeatRestriction } = await import('./workspace-seat-restriction')
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const rose = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
  })
  const sid = d41.turns[0].sessionId
  h.records.set(sid, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid)
  h.db.db
    .prepare('INSERT INTO bot_group_workspace_stops VALUES(?,?,?,0)')
    .run(sid, 'Rose', 'pre-ticket')
  h.db.db
    .prepare(
      'INSERT INTO bot_workspace_stop_instances(ticket,session,operation,fence,confirmed) VALUES(?,?,?,?,1)'
    )
    .run('pre-ticket', sid, 'pre-op', 1)
  const preOffer = await resumeWorkspace(h.groups, {
    groupId: h.groupId,
    rootId: 'D41',
    operationId: 'D41Rose'
  })
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    1,
    [rose.sessionId],
    async (ticket) => {
      await finishSeatRestriction(h.groups, h.groupId, ticket)
    }
  )
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    2,
    []
  )
  let sends = 0
  deliverResumeMock.mockImplementation(async (_g, _m, t) => {
    await authorizeWorkspace(h.db, h.authority, t.sessionId)
    sends++
    return true
  })
  // Replay pre-restriction ticket -> rejected
  await expect(
    resumeWorkspace(h.groups, {
      groupId: h.groupId,
      rootId: 'D41',
      operationId: 'D41Rose',
      approval: preOffer.approval
    })
  ).rejects.toThrow()
  expect(sends).toBe(0)
  // Valid fresh ticket -> succeeds once
  const postOffer = await resumeWorkspace(h.groups, {
    groupId: h.groupId,
    rootId: 'D41',
    operationId: 'D41Rose'
  })
  await resumeWorkspace(h.groups, {
    groupId: h.groupId,
    rootId: 'D41',
    operationId: 'D41Rose',
    approval: postOffer.approval
  })
  expect(sends).toBe(1)
  // Reopen & replay both preOffer and postOffer -> both rejected
  const reopened = h.reopen()
  for (const badApproval of [preOffer.approval, postOffer.approval]) {
    await expect(
      resumeWorkspace(reopened.groups, {
        groupId: h.groupId,
        rootId: 'D41',
        operationId: 'D41Rose',
        approval: badApproval
      })
    ).rejects.toThrow()
  }
  expect(sends).toBe(1)
})
