import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  setWorkspace,
  authorizeWorkspace,
  type WorkspaceTarget
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import {
  ensureWorkspaceTables,
  assertWorkspacePostOpen,
  resumeTicket
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import { getBotGroupMessage } from '../runtime/orchestration/db/bot-groups/bot-group-messages-db'
import { selectOwnedMail } from '../runtime/orchestration/structured-mail-owner-narrowing'
import { installWorkspaceHost, workspaceExecution } from './bot-workspace-execution'
import { narrowGroupMailBatch, reserveGroupMailTurn } from './bot-group-peer-requests'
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

function createHarness() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-recheck-')))
  const dbPath = join(dir, 'isolated.db')
  let db = new OrchestrationDb(dbPath)
  onTestFinished(() => {
    try {
      db.close()
    } catch {
      /* already closed */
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
  const dirA = join(dir, 'dir1', 'same')
  const dirB = join(dir, 'dir2', 'same')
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
  const endedChildren = new Map<
    string,
    {
      generation: string
      fence: number
      rootGone: boolean
      deathEvidenceKind?: 'kill-delivered'
      outcomeLost?: true
      cause: string
      reason: null
      duringStartup: false
      endedAt: { seq: number }
    }
  >()
  const queued = new Map<
    string,
    { state: string; body: Record<string, unknown>; messageId: string }[]
  >()
  const returned: string[] = []
  const withdrawn: string[] = []
  const cancelled: string[] = []
  const dropReturnFor = new Set<string>()
  const records = new Map<
    string,
    { provider: string; permissionMode: string; lease: { runtimeFence: number } }
  >()

  const hostObj = {
    serialize: exits.serialize,
    reads: {
      workspaceStopChild: (id: string) => (live.has(id) ? exits.child(id) : undefined),
      workspaceEndedChild: (id: string) => endedChildren.get(id),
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
        requireWritableRecord: (s: string) => {
          const rec = records.get(s)
          if (!rec) {
            throw new Error(`missing record ${s}`)
          }
          return rec
        }
      }
    },
    cancel: async (
      _caller: unknown,
      { envelope }: { envelope: { sessionId: string; clientOperationId: string } }
    ) => {
      cancelled.push(envelope.sessionId)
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
            returned.push(...ids)
            const list = queued.get(s) ?? []
            queued.set(
              s,
              list.map((c) =>
                ids.includes(c.messageId) && !dropReturnFor.has(c.messageId)
                  ? { ...c, state: 'stopped' }
                  : c
              )
            )
          },
          withdraw: async (ids: string[]) => {
            withdrawn.push(...ids)
            const list = queued.get(s) ?? []
            queued.set(
              s,
              list.map((c) => (ids.includes(c.messageId) ? { ...c, state: 'withdrawn' } : c))
            )
          }
        }
      }
    })
  }
  hostMock.mockResolvedValue(hostObj)

  const reopen = () => {
    db.close()
    db = new OrchestrationDb(dbPath)
    groups = makeGroups()
    installWorkspaceHost(db, authority)
    return { db, groups }
  }

  return {
    dir,
    dbPath,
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
    exits,
    live,
    refused,
    endedChildren,
    queued,
    returned,
    withdrawn,
    cancelled,
    dropReturnFor,
    records,
    hostObj,
    reopen
  }
}

it('seat restriction withdraws queued QRose card from real journal and refuses unlock if queue fails to drain', async () => {
  const h = createHarness()
  const { finishSeatRestriction } = await import('./workspace-seat-restriction')
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const roseMember = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [
      { ...roseMember, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }
    ]
  })
  const q42 = h.groups.store.append({
    id: 'Q42',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'queued',
    createdAt: 2,
    turns: [{ ...roseMember, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'QRose' }]
  })
  const sid = d41.turns[0].sessionId
  expect(q42.turns[0].sessionId).toBe(sid)
  h.records.set(sid, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid)
  h.queued.set(sid, [{ state: 'waiting', body: {}, messageId: 'QRose' }])

  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    1,
    [roseMember.sessionId],
    async (ticket) => {
      await finishSeatRestriction(h.groups, h.groupId, ticket)
    }
  )

  expect(h.returned).toContain('QRose')
  const remaining = (
    await (await h.hostObj.conversation(sid)).journal.queuedMessages.list()
  ).filter((c) => c.state === 'waiting')
  expect(remaining).toEqual([])
  const qTurn = h.groups.store.message('Q42')?.turns.find((t) => t.operationId === 'QRose')
  expect(qTurn?.failure?.code).toBe('groupTurnInactive')

  const reopened = h.reopen()
  const pendingRow = reopened.db.db
    .prepare('SELECT pending FROM bot_workspace_restrictions WHERE group_id=? AND bot_id=?')
    .get(h.groupId, 'Rose')
  expect(pendingRow?.pending).toBe(0)
})

it('refuses to unlock restriction if queued card remains waiting after returnStopped', async () => {
  const h = createHarness()
  const { finishSeatRestriction } = await import('./workspace-seat-restriction')
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const roseMember = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [
      { ...roseMember, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }
    ]
  })
  h.groups.store.append({
    id: 'Q42',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'queued',
    createdAt: 2,
    turns: [{ ...roseMember, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'QRose' }]
  })
  const sid = d41.turns[0].sessionId
  h.records.set(sid, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid)
  h.queued.set(sid, [{ state: 'waiting', body: {}, messageId: 'QRose' }])
  h.dropReturnFor.add('QRose')

  await expect(
    setWorkspace(
      h.groups,
      h.authority,
      h.groupId,
      { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
      1,
      [roseMember.sessionId],
      async (ticket) => {
        await finishSeatRestriction(h.groups, h.groupId, ticket)
      }
    )
  ).rejects.toThrow()

  const pendingRow = h.db.db
    .prepare('SELECT pending FROM bot_workspace_restrictions WHERE group_id=? AND bot_id=?')
    .get(h.groupId, 'Rose')
  expect(pendingRow?.pending).toBe(1)
})

it('grandchild 2/3 refusal stays locked across reopen, read-only inspect has zero side effects, and per-instance recheck unlocks only with real exit proof', async () => {
  const h = createHarness()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const mod = (await import('./workspace-seat-restriction')) as Record<string, unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const finishSeatRestriction = mod.finishSeatRestriction as (
    groups: unknown,
    groupId: string,
    ticket: string
  ) => Promise<void>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const inspectWorkspaceStopStatus = mod.inspectWorkspaceStopStatus as
    | ((groups: unknown, groupId: string, threadId?: string) => Promise<Record<string, unknown>>)
    | undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const recheckSeatRestriction = mod.recheckSeatRestriction as
    | ((groups: unknown, groupId: string, ticket?: string) => Promise<Record<string, unknown>>)
    | undefined

  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const roseMember = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [
      { ...roseMember, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }
    ]
  })
  const sid = d41.turns[0].sessionId
  const child = `bot-workspace-worker-${randomUUID()}`
  const grand = `bot-workspace-worker-${randomUUID()}`
  h.db.bindBotGroupWorker('disp-child', 'D41Rose')
  h.db.bindBotGroupWorker('disp-grand', 'D41Rose')
  h.db.db
    .prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)')
    .run(child, sid, 'disp-child')
  h.db.db
    .prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)')
    .run(grand, child, 'disp-grand')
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
      [roseMember.sessionId],
      async (ticket) => {
        savedTicket = ticket
        await finishSeatRestriction(h.groups, h.groupId, ticket)
      }
    )
  ).rejects.toThrow()

  const reopened = h.reopen()
  expect(() =>
    assertWorkspacePostOpen(reopened.db, [{ botId: 'Rose' }], h.groupId, h.groupId, true)
  ).toThrow()

  // Must provide zero-side-effect read-only inspect
  expect(typeof inspectWorkspaceStopStatus).toBe('function')
  const cancelsBefore = h.cancelled.length
  const status = await inspectWorkspaceStopStatus!(reopened.groups, h.groupId)
  expect(h.cancelled.length).toBe(cancelsBefore)
  expect(status.unconfirmedInstances).toEqual([grand])

  // Must provide controlled per-instance recheck under original ticket
  expect(typeof recheckSeatRestriction).toBe('function')

  // While grandchild still refuses, recheck keeps pending=1
  await expect(recheckSeatRestriction!(reopened.groups, h.groupId, savedTicket)).rejects.toThrow()
  expect(
    reopened.db.db
      .prepare('SELECT pending FROM bot_workspace_restrictions WHERE group_id=? AND ticket=?')
      .get(h.groupId, savedTicket)?.pending
  ).toBe(1)

  // Fault injection: if grandchild disappears with kill-delivered (unproven workload exit), recheck MUST refuse unlock
  h.live.delete(grand)
  const grandRow = reopened.db.db
    .prepare(
      'SELECT generation, fence FROM bot_workspace_stop_instances WHERE ticket=? AND session=?'
    )
    .get(savedTicket, grand)
  h.endedChildren.set(grand, {
    generation: String(grandRow?.generation ?? 'g'),
    fence: Number(grandRow?.fence ?? 1),
    rootGone: true,
    deathEvidenceKind: 'kill-delivered',
    cause: 'user-stop',
    reason: null,
    duringStartup: false,
    endedAt: { seq: 1 }
  })
  await expect(recheckSeatRestriction!(reopened.groups, h.groupId, savedTicket)).rejects.toThrow()
  expect(
    reopened.db.db
      .prepare('SELECT pending FROM bot_workspace_restrictions WHERE group_id=? AND ticket=?')
      .get(h.groupId, savedTicket)?.pending
  ).toBe(1)

  // Now grandchild exits cleanly (either live retry succeeds or clean endedChild proof)
  h.endedChildren.delete(grand)
  h.refused.delete(grand)
  h.live.add(grand)
  const unlocked = await recheckSeatRestriction!(reopened.groups, h.groupId, savedTicket)
  expect(unlocked.unlocked).toBe(true)
  expect(
    reopened.db.db
      .prepare('SELECT pending FROM bot_workspace_restrictions WHERE group_id=? AND ticket=?')
      .get(h.groupId, savedTicket)?.pending
  ).toBe(0)
  expect(
    reopened.db.db
      .prepare(
        'SELECT count(*) AS n FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=0'
      )
      .get(savedTicket)?.n
  ).toBe(0)
})

it('after stop confirmed and write permission restored, old ticket stays permanently rejected, new approval runs once on original root/dir, and manual stop permanently forbids resume', async () => {
  const h = createHarness()
  const { finishSeatRestriction } = await import('./workspace-seat-restriction')
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const roseMember = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run original',
    createdAt: 1,
    turns: [
      { ...roseMember, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }
    ]
  })
  const sid = d41.turns[0].sessionId
  const workFile = join(h.dirA, 'work.txt')
  writeFileSync(workFile, 'seed|')
  h.records.set(sid, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid)

  // Pre-restriction offer (from an earlier bot-level stop)
  h.db.db
    .prepare('INSERT INTO bot_group_workspace_stops VALUES(?,?,?,0)')
    .run(sid, 'Rose', 'old-stop-ticket')
  h.db.db
    .prepare(
      'INSERT INTO bot_workspace_stop_instances(ticket,session,operation,fence,confirmed) VALUES(?,?,?,?,1)'
    )
    .run('old-stop-ticket', sid, 'old-stop-op', 1)
  const oldOffer = await resumeWorkspace(h.groups, {
    groupId: h.groupId,
    rootId: 'D41',
    operationId: 'D41Rose'
  })
  expect(oldOffer.approval).toBeTruthy()

  // Now restrict Rose to read-only and stop cleanly
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    1,
    [roseMember.sessionId],
    async (ticket) => {
      await finishSeatRestriction(h.groups, h.groupId, ticket)
    }
  )

  // While restricted: both old offer and new offer must fail
  await expect(
    resumeWorkspace(h.groups, {
      groupId: h.groupId,
      rootId: 'D41',
      operationId: 'D41Rose',
      approval: oldOffer.approval
    })
  ).rejects.toThrow()
  await expect(
    resumeWorkspace(h.groups, {
      groupId: h.groupId,
      rootId: 'D41',
      operationId: 'D41Rose'
    })
  ).rejects.toThrow()

  // Lift restriction (restore write permission)
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    2,
    []
  )

  // Old session must stay permanently revoked in bot_workspace_revocations
  expect(
    h.db.db.prepare('SELECT 1 FROM bot_workspace_revocations WHERE session_id=?').get(sid)
  ).toBeTruthy()
  expect(() => workspaceExecution(h.db, sid)).toThrow()

  // Old pre-restriction approval MUST stay permanently rejected even after write restored
  let writes = 0
  deliverResumeMock.mockImplementation(async (_groups, _msg, turn) => {
    const route = await authorizeWorkspace(h.db, h.authority, turn.sessionId)
    expect(route.target.path).toBe(h.dirA)
    writeFileSync(workFile, `${readFileSync(workFile, 'utf8')}approved|`)
    writes++
    return true
  })
  await expect(
    resumeWorkspace(h.groups, {
      groupId: h.groupId,
      rootId: 'D41',
      operationId: 'D41Rose',
      approval: oldOffer.approval
    })
  ).rejects.toThrow()
  expect(writes).toBe(0)

  // Request a BRAND-NEW approval after stop confirmed + write restored
  expect(resumeTicket(h.db, sid, 'D41Rose')).toBeTruthy()
  const freshOffer = await resumeWorkspace(h.groups, {
    groupId: h.groupId,
    rootId: 'D41',
    operationId: 'D41Rose'
  })
  expect(freshOffer.approval).toBeTruthy()
  expect(freshOffer.approval).not.toBe(oldOffer.approval)

  // Consume new approval -> writes EXACTLY ONCE to original dirA
  const done = await resumeWorkspace(h.groups, {
    groupId: h.groupId,
    rootId: 'D41',
    operationId: 'D41Rose',
    approval: freshOffer.approval
  })
  expect(done.operationId).toBeTruthy()
  expect(writes).toBe(1)
  expect(readFileSync(workFile, 'utf8')).toBe('seed|approved|')

  // Second request or replay after reopen MUST fail permanently
  const reopened = h.reopen()
  await expect(
    resumeWorkspace(reopened.groups, {
      groupId: h.groupId,
      rootId: 'D41',
      operationId: 'D41Rose'
    })
  ).rejects.toThrow()
  await expect(
    resumeWorkspace(reopened.groups, {
      groupId: h.groupId,
      rootId: 'D41',
      operationId: 'D41Rose',
      approval: freshOffer.approval
    })
  ).rejects.toThrow()
  expect(writes).toBe(1)
})

it('fixes lineage undefined operationId, transition missing worker_operations table, orphan backfill, revocation-only late report retirement, and original group receipt', async () => {
  // (a) Minimal DB calling ensureWorkspaceTables must support getBotGroupMessage without missing bot_group_worker_operations
  const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-min-db-')))
  onTestFinished(() => rmSync(tmp, { recursive: true, force: true }))
  const rawDb = new DatabaseSync(join(tmp, 'min.db'))
  onTestFinished(() => rawDb.close())
  rawDb.exec(
    'CREATE TABLE bot_groups(id TEXT PRIMARY KEY,record TEXT);CREATE TABLE bot_group_messages(id TEXT PRIMARY KEY,group_id TEXT,record TEXT,sequence INTEGER);CREATE TABLE bot_group_operations(operation_id TEXT PRIMARY KEY,message_id TEXT);CREATE TABLE bot_group_pending(operation_id TEXT);'
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  ensureWorkspaceTables({ db: rawDb } as never)
  rawDb.prepare('INSERT INTO bot_group_messages VALUES(?,?,?,?)').run(
    'm1',
    'g1',
    JSON.stringify({
      id: 'm1',
      groupId: 'g1',
      author: { kind: 'owner' },
      text: 'hi',
      createdAt: 1,
      turns: []
    }),
    1
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  expect(getBotGroupMessage.call({ db: rawDb } as never, 'm1')?.id).toBe('m1')

  // (b) Revocation-only late report (without moving stoppedThroughSequence) + orphan backfill + undefined operationId guard
  const h = createHarness()
  const { finishSeatRestriction } = await import('./workspace-seat-restriction')
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const roseMember = h.group.members[0]
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...roseMember, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op41' }]
  })
  const sid = d41.turns[0].sessionId
  const to = `orca_session_id:${sid}`
  h.records.set(sid, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid)

  const runId = h.db.createRun({
    objective: 'late-report',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const startWorker = (op?: string) => {
    const id = h.db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 4,
      taskSpec: 'w',
      taskRunId: runId,
      startOptions: {}
    }).dispatch.id
    if (op) {
      h.groups.store.bindWorker(id, op)
    }
    return id
  }
  const dispOld = startWorker('op41')
  const dispOrphanOld = startWorker()

  // Restrict Rose WITHOUT moving stoppedThroughSequence
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    1,
    [roseMember.sessionId],
    async (ticket) => {
      await finishSeatRestriction(h.groups, h.groupId, ticket)
    }
  )

  const lateRevoked = h.db.insertMessage({
    runId,
    from: `dispatch:${dispOld}`,
    to,
    subject: 'late-after-revoke',
    type: 'worker_done'
  })
  const orphanMsg = h.db.insertMessage({
    runId,
    from: `dispatch:${dispOrphanOld}`,
    to,
    subject: 'orphan',
    type: 'worker_done'
  })

  const select = () =>
    selectOwnedMail(
      {
        host: { narrowBatch: (s, rows) => narrowGroupMailBatch(h.groups, s, rows) },
        resolveStructuredTarget: () => ({ sessionId: sid }),
        getMessageWaiters: () => undefined
      },
      {
        sessionId: sid,
        mailboxHandle: to,
        db: h.db,
        offerable: () => true,
        reservedTypes: undefined
      }
    )

  // Revocation-only late report MUST be retired (not selected!), orphan stays pending (not delivered!)
  expect(await select()).toEqual([])
  expect(
    h.db.db.prepare('SELECT delivered_at FROM messages WHERE id=?').get(lateRevoked.id)
      ?.delivered_at
  ).toBeTruthy()
  expect(
    h.db.db.prepare('SELECT delivered_at FROM messages WHERE id=?').get(orphanMsg.id)?.delivered_at
  ).toBeFalsy()

  // Backfill orphan dispatch -> bound to revoked op41 -> now re-select retires it cleanly!
  h.groups.store.bindWorker(dispOrphanOld, 'op41')
  expect(await select()).toEqual([])
  expect(
    h.db.db.prepare('SELECT delivered_at FROM messages WHERE id=?').get(orphanMsg.id)?.delivered_at
  ).toBeTruthy()

  // Active post E43 after lifting restriction + undefined operationId guard on reserveGroupMailTurn
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    2,
    []
  )
  const e43 = h.groups.store.append({
    id: 'E43',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'fresh',
    createdAt: 3,
    turns: [{ ...roseMember, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op43' }]
  })
  const sid2 = e43.turns[0].sessionId
  const dispFresh = startWorker('op43')
  const freshMsg = h.db.insertMessage({
    runId,
    from: `dispatch:${dispFresh}`,
    to: `orca_session_id:${sid2}`,
    subject: 'fresh-done',
    type: 'worker_done'
  })

  // Calling reserveGroupMailTurn with undefined operationId MUST throw a clean domain error, NOT ERR_INVALID_ARG_TYPE
  let caught: unknown
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    reserveGroupMailTurn(h.groups, {
      sessionId: sid2,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      operationId: undefined as unknown as string,
      body: {
        from: {
          orchestration: {
            message: 'mail-notice',
            messages: [{ messageId: freshMsg.id }]
          }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    } as never)
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(Error)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  expect((caught as { code?: string }).code).not.toBe('ERR_INVALID_ARG_TYPE')

  // Original group receipt closed loop: pending -> stored, replay reconciles once
  const receipt = workspaceReceipt(h.groups, e43, e43.turns[0], 'turn-43', 'verified reply')
  expect(receipt).toBeTruthy()
  expect(receipt!.admit()).toBe(true)
  h.groups.store.update({
    ...e43,
    turns: e43.turns.map((t) => ({ ...t, reply: 'verified reply' }))
  })
  expect(receipt!.confirm()).toBe(true)
  const storedRow = h.db.db
    .prepare('SELECT status FROM bot_workspace_receipts WHERE operation=?')
    .get('op43')
  expect(storedRow?.status).toBe('stored')
})
