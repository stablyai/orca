import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  setWorkspace,
  authorizeWorkspace,
  type WorkspaceTarget
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import {
  resumeTicket,
  verifiedSource
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import { installWorkspaceHost } from './bot-workspace-execution'
import {
  finishSeatRestriction,
  inspectWorkspaceStopStatus,
  recheckSeatRestriction
} from './workspace-seat-restriction'
import { resumeWorkspace } from './bot-workspace-resume'
import { plannedGroupMessages } from './workspace-plan'
import { room, setup } from './bot-group-recovery.test-fixture'
import { makeTestBot } from './bot.test-fixture'
import { simulatedExits } from './workspace-stop.test-fixture'

const hostMock = vi.hoisted(() => vi.fn())
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: hostMock
}))

const hostRegistryMock = vi.hoisted(() => vi.fn())
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => hostRegistryMock()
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

function createEnv() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-multi-')))
  const dbPath = join(dir, 'isolated.db')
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
  const makeGroups = (storeOverride?: Record<string, unknown>) =>
    setup({
      bots: { enabled: () => true, assertEnabled: () => {}, list: () => bots },
      getOrchestrationDb: () => db,
      getExistingOrchestrationDbForReceipts: () => db,
      ...(storeOverride ? { requireStore: () => storeOverride } : {})
    }).groups
  let groups = makeGroups()
  const groupId = randomUUID()
  const group = {
    ...room(groupId),
    members: bots.map((b) => ({ botId: b.id, sessionId: `bot-group-member-${groupId}-${b.id}` }))
  }
  groups.store.put(group)
  const serviceId = randomUUID()
  const dirA = join(dir, 'west', 'same')
  const dirB = join(dir, 'east', 'same')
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

  let exits = simulatedExits()
  let live = new Set<string>()
  let refused = new Set<string>()
  let endedChildren = new Map<string, Record<string, unknown>>()
  let records = new Map<
    string,
    {
      provider: string
      permissionMode: string
      lease: { runtimeFence: number }
      launchDirectory?: string
    }
  >()
  let queued = new Map<
    string,
    { state: string; body: Record<string, unknown>; messageId: string }[]
  >()

  const buildHost = () => ({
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
                ids.includes(c.messageId) ? { ...c, state: 'returned' } : c
              )
            )
          },
          withdraw: async () => {}
        }
      }
    })
  })
  let hostObj = buildHost()
  hostMock.mockImplementation(async () => hostObj)
  hostRegistryMock.mockImplementation(() => hostObj)

  // TRUE COLD RESTART: destroys ALL in-memory maps/state, closes SQLite, opens brand-new handle from disk
  const coldRestart = () => {
    db.close()
    exits = simulatedExits()
    live = new Set<string>()
    refused = new Set<string>()
    endedChildren = new Map()
    queued = new Map()
    // Keep only on-disk session records (with leases), zero live children & zero in-memory endedChild
    const diskRecords = new Map(records)
    records = diskRecords
    db = new OrchestrationDb(dbPath)
    groups = makeGroups()
    installWorkspaceHost(db, authority)
    hostObj = buildHost()
    return { db, groups, hostObj }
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
    get live() {
      return live
    },
    get refused() {
      return refused
    },
    get endedChildren() {
      return endedChildren
    },
    get records() {
      return records
    },
    get queued() {
      return queued
    },
    makeGroups,
    coldRestart
  }
}

it('enforces workloadExited in-process, tracks late-spawned depth-3 descendant, and unlocks after TRUE cold restart via durable SQLite exit proofs', async () => {
  const h = createEnv()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const stopsMod =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    (await import('../runtime/orchestration/db/bot-groups/bot-group-workspace-stops')) as Record<
      string,
      unknown
    >
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const recordWorkspaceExitProof = stopsMod.recordWorkspaceExitProof as
    | ((conn: unknown, proof: Record<string, unknown>) => void)
    | undefined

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
  const greatGrand = `bot-workspace-worker-${randomUUID()}`
  h.db.bindBotGroupWorker('disp-c', 'D41Rose')
  h.db.bindBotGroupWorker('disp-g', 'D41Rose')
  h.db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)').run(child, sid, 'disp-c')
  h.db.db
    .prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)')
    .run(grand, child, 'disp-g')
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

  // (1) Same-process endedChild with rootGone=true ONLY (missing workloadExited=true) MUST REFUSE unlock!
  h.live.delete(grand)
  const grandRow = h.db.db
    .prepare(
      'SELECT generation, fence FROM bot_workspace_stop_instances WHERE ticket=? AND session=?'
    )
    .get(savedTicket, grand)
  h.endedChildren.set(grand, {
    generation: String(grandRow?.generation ?? 'g'),
    fence: Number(grandRow?.fence ?? 1),
    rootGone: true,
    cause: 'user-stop',
    reason: null,
    duringStartup: false,
    endedAt: { seq: 1 }
  })
  await expect(recheckSeatRestriction(h.groups, h.groupId, savedTicket)).rejects.toThrow()

  // (2) Late-spawned depth-3 great-grandchild appears after first pass (no initial row in bot_workspace_stop_instances)
  h.db.bindBotGroupWorker('disp-gg', 'D41Rose')
  h.db.db
    .prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)')
    .run(greatGrand, grand, 'disp-gg')
  h.records.set(greatGrand, {
    provider: 'codex',
    permissionMode: 'ask',
    lease: { runtimeFence: 1 }
  })

  // (3) Persist durable exit proofs to SQLite for both grand & greatGrand, then perform TRUE COLD RESTART
  expect(typeof recordWorkspaceExitProof).toBe('function')
  recordWorkspaceExitProof!(h.db, {
    sessionId: grand,
    fence: Number(grandRow?.fence ?? 1),
    generation: String(grandRow?.generation ?? 'g'),
    rootExited: true,
    workloadExited: true
  })
  recordWorkspaceExitProof!(h.db, {
    sessionId: greatGrand,
    fence: 1,
    generation: 'gg-gen-1',
    rootExited: true,
    workloadExited: true
  })

  // TRUE COLD RESTART: all in-memory maps/endedChildren destroyed; ONLY disk SQLite remains!
  const cold = h.coldRestart()
  expect(cold.hostObj.reads.workspaceEndedChild(grand)).toBeUndefined()
  const unlocked = await recheckSeatRestriction(cold.groups, h.groupId, savedTicket)
  expect(unlocked.unlocked).toBe(true)
  expect(
    cold.db.db
      .prepare(
        'SELECT count(*) AS n FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=1'
      )
      .get(savedTicket)?.n
  ).toBe(4)
})

it('inspectWorkspaceStopStatus includes bot_group_workspace_stops(pending=1) and uncertainBots consistently with workspaceActivity', async () => {
  const h = createEnv()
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
  h.db.db
    .prepare('INSERT INTO bot_group_workspace_stops VALUES(?,?,?,1)')
    .run(d41.turns[0].sessionId, 'Rose', 'bot-stop-t1')
  h.db.db.prepare('INSERT INTO bot_workspace_uncertain VALUES(?,?)').run('Rose', 'unc-t1')

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const status = (await inspectWorkspaceStopStatus(h.groups, h.groupId)) as Record<string, unknown>
  expect(status.pending).toBe(true)
  expect(Array.isArray(status.pendingStops)).toBe(true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  expect((status.pendingStops as unknown[]).length).toBe(1)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  expect((status.uncertainBots as unknown[]).length).toBe(1)
})

it('multi-round interleaved restrict/lift preserves historical ticket_1 for D41 resumeTicket AND verifiedSource', async () => {
  const h = createEnv()
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const rose = h.group.members[0]

  // Round 1: D41 -> restrict 1 -> unlock 1 -> lift 1
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'round 1 task',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
  })
  const sid1 = d41.turns[0].sessionId
  h.records.set(sid1, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid1)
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

  // Round 2: new post E43 -> restrict 2 -> unlock 2 -> lift 2
  const e43 = h.groups.store.append({
    id: 'E43',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'round 2 task',
    createdAt: 2,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'E43Rose' }]
  })
  const sid2 = e43.turns[0].sessionId
  h.records.set(sid2, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid2)
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    3,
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
    4,
    []
  )

  // Historical D41 MUST still obtain a valid resumeTicket after Round 2!
  const ticket1 = resumeTicket(h.db, sid1, 'D41Rose')
  expect(ticket1).toBeTruthy()
  let resumedSession = ''
  deliverResumeMock.mockImplementationOnce(async (_g, _m, t) => {
    const route = await authorizeWorkspace(h.db, h.authority, t.sessionId)
    resumedSession = t.sessionId
    expect(route.target.path).toBe(h.dirA)
    return true
  })
  const offer = await resumeWorkspace(h.groups, {
    groupId: h.groupId,
    rootId: 'D41',
    operationId: 'D41Rose'
  })
  await resumeWorkspace(h.groups, {
    groupId: h.groupId,
    rootId: 'D41',
    operationId: 'D41Rose',
    approval: offer.approval
  })
  expect(resumedSession).toBeTruthy()

  // Now do Round 3 restrict/lift -> verifiedSource on D41's negative-revision resumed session MUST NOT break!
  const f45 = h.groups.store.append({
    id: 'F45',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'round 3 task',
    createdAt: 3,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'F45Rose' }]
  })
  const sid3 = f45.turns[0].sessionId
  h.records.set(sid3, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
  h.live.add(sid3)
  h.records.set(resumedSession, {
    provider: 'codex',
    permissionMode: 'ask',
    lease: { runtimeFence: 1 }
  })
  h.live.add(resumedSession)
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    5,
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
    6,
    []
  )
  const resumedRoute = h.db.getWorkspaceSession(resumedSession)!
  expect(() => verifiedSource(h.db, resumedRoute, 'D41')).not.toThrow()
})

it('resumeTicket recursively verifies depth >= 2 and depth 3 descendant workers', async () => {
  const h = createEnv()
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
    text: 'deep tree',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
  })
  const sid = d41.turns[0].sessionId
  const child = `bot-workspace-worker-${randomUUID()}`
  const grand = `bot-workspace-worker-${randomUUID()}`
  const greatGrand = `bot-workspace-worker-${randomUUID()}`
  h.db.bindBotGroupWorker('dc', 'D41Rose')
  h.db.bindBotGroupWorker('dg', 'D41Rose')
  h.db.bindBotGroupWorker('dgg', 'D41Rose')
  h.db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)').run(child, sid, 'dc')
  h.db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)').run(grand, child, 'dg')
  h.db.db
    .prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)')
    .run(greatGrand, grand, 'dgg')
  for (const s of [sid, child, grand, greatGrand]) {
    h.records.set(s, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
    h.live.add(s)
  }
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
  expect(resumeTicket(h.db, sid, 'D41Rose')).toBeTruthy()

  // Now remove depth-3 great-grandchild's stop_instances row -> resumeTicket MUST return undefined!
  h.db.db.prepare('DELETE FROM bot_workspace_stop_instances WHERE session=?').run(greatGrand)
  expect(resumeTicket(h.db, sid, 'D41Rose')).toBeUndefined()
})

it('verifyActualLaunchDirectory rejects replaced inode and never leaks out-of-whitelist private path', async () => {
  const h = createEnv()
  const hiddenDir = join(h.dir, 'private-vault', 'hidden-dir')
  mkdirSync(hiddenDir, { recursive: true })
  const folderUuid = h.folderA.slice('folder:'.length)
  const groups = h.makeGroups({
    getFolderWorkspaces: () => [
      { id: folderUuid, name: 'same', folderPath: h.dirA, executionHostId: 'local' }
    ],
    getRepos: () => [],
    getAllWorktreeMetaForHost: () => ({})
  })
  await setWorkspace(
    groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const rose = h.group.members[0]
  const msg = groups.store.append({
    id: 'M1',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op1' }]
  })
  const sid = msg.turns[0].sessionId
  // Claim opening so session is opened
  h.db.db.prepare('DELETE FROM bot_workspace_unopened WHERE session_id=?').run(sid)

  // Case 1: Out-of-whitelist private path -> MUST NOT verify and MUST NOT expose 'private-vault/hidden-dir'
  h.records.set(sid, {
    provider: 'codex',
    permissionMode: 'ask',
    lease: { runtimeFence: 1 },
    launchDirectory: hiddenDir
  })
  const outOfWhitelist = (await plannedGroupMessages(groups, [msg]))[0].turns[0]
  expect(outOfWhitelist.workspaceActualVerified).toBe(false)
  expect(outOfWhitelist.workspaceActual).toBeUndefined()

  // Case 2: Valid dirA initially, then rm + recreate dirA (changes inode!) -> MUST reject as unverified!
  h.records.set(sid, {
    provider: 'codex',
    permissionMode: 'ask',
    lease: { runtimeFence: 1 },
    launchDirectory: h.dirA
  })
  rmSync(h.dirA, { recursive: true, force: true })
  mkdirSync(h.dirA, { recursive: true })
  writeFileSync(join(h.dirA, 'marker.txt'), 'recreated')
  const replacedInode = (await plannedGroupMessages(groups, [msg]))[0].turns[0]
  expect(replacedInode.workspaceActualVerified).toBe(false)
  expect(replacedInode.workspaceActual).toBeUndefined()
})

it('reconcileWorkspaceReceipt transitions pending->stored when original group reply exists, and workspaceExecutionPending distinguishes unverified execution from delivery pending', async () => {
  const h = createEnv()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const mod = (await import('./workspace-seat-restriction')) as Record<string, unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const reconcileWorkspaceReceipt = mod.reconcileWorkspaceReceipt as
    | ((groups: unknown, groupId: string, operationId: string) => Promise<Record<string, unknown>>)
    | undefined
  expect(typeof reconcileWorkspaceReceipt).toBe('function')

  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const rose = h.group.members[0]
  const m1 = h.groups.store.append(
    {
      id: 'M1',
      groupId: h.groupId,
      author: { kind: 'owner' },
      text: 'run',
      createdAt: 1,
      turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op1' }]
    },
    new Map([['op1', 'ctx']])
  )
  // Pending execution (no reply, no receipt yet) -> workspaceExecutionPending=true, workspaceDeliveryPending=false
  const folderUuid = h.folderA.slice('folder:'.length)
  const groupsWithStore = h.makeGroups({
    getFolderWorkspaces: () => [
      { id: folderUuid, name: 'same', folderPath: h.dirA, executionHostId: 'local' }
    ],
    getRepos: () => [],
    getAllWorktreeMetaForHost: () => ({})
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const execProj = (await plannedGroupMessages(groupsWithStore, [m1]))[0].turns[0] as Record<
    string,
    unknown
  >
  expect(execProj.workspaceExecutionPending).toBe(true)
  expect(execProj.workspaceDeliveryPending).toBe(false)

  // Now simulate reply stored in original group while bot_workspace_receipts is still pending
  h.db.db
    .prepare("INSERT INTO bot_workspace_receipts VALUES(?,?,?,?,?,?,'pending')")
    .run('op1', 'turn-1', m1.turns[0].sessionId, 'M1', h.groupId, 'M1')
  h.groups.store.update({ ...m1, turns: m1.turns.map((t) => ({ ...t, reply: 'completed text' })) })
  const res = await reconcileWorkspaceReceipt!(h.groups, h.groupId, 'op1')
  expect(res.state).toBe('stored')
  expect(res.deliveredInGroup).toBe(true)
  expect(
    h.db.db.prepare('SELECT status FROM bot_workspace_receipts WHERE operation=?').get('op1')
      ?.status
  ).toBe('stored')
})
