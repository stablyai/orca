import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
  recordWorkspaceExitProof,
  resumeTicket,
  verifiedSource
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import { installWorkspaceHost } from './bot-workspace-execution'
import {
  finishSeatRestriction,
  recheckPendingRestrictionsOnStartup,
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

it('>=2 interleaved restrict/lift rounds + D41/E43 + depth-3 tree + concurrent double approval + TRUE cold restart + inode swap', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-stress-')))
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
  const dirA = join(dir, 'west', 'same')
  const dirB = join(dir, 'east', 'same')
  mkdirSync(dirA, { recursive: true })
  mkdirSync(dirB, { recursive: true })
  const folderAUuid = randomUUID()
  const folderBUuid = randomUUID()
  const folderA = `folder:${folderAUuid}`
  const folderB = `folder:${folderBUuid}`
  const targets = new Map([
    [folderA, dirA],
    [folderB, dirB]
  ])
  const bots = [makeTestBot({ id: 'Rose', folderWorkspaceId: 'Rose' })]
  const makeGroups = () =>
    setup({
      bots: { enabled: () => true, assertEnabled: () => {}, list: () => bots },
      getOrchestrationDb: () => db,
      getExistingOrchestrationDbForReceipts: () => db,
      requireStore: () => ({
        getFolderWorkspaces: () => [
          { id: folderAUuid, name: 'same', folderPath: dirA, executionHostId: 'local' },
          { id: folderBUuid, name: 'same', folderPath: dirB, executionHostId: 'local' }
        ],
        getRepos: () => [],
        getAllWorktreeMetaForHost: () => ({})
      })
    }).groups

  let groups = makeGroups()
  const groupId = randomUUID()
  const rose = { botId: 'Rose', sessionId: `bot-group-member-${groupId}-Rose` }
  groups.store.put({ ...room(groupId), members: [rose] })
  const serviceId = randomUUID()
  const authority = {
    serviceId,
    canExecute: () => true,
    canManage: () => true,
    allowWorker: () => true,
    botHome: () => ({ workspaceId: 'folder:Rose', agent: 'codex' }),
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
  const records = new Map<
    string,
    {
      provider: string
      permissionMode: string
      lease: { runtimeFence: number }
      launchDirectory?: string
    }
  >()
  const buildHost = () => ({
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
    conversation: async () => ({
      journal: {
        queuedMessages: {
          list: async () => [],
          returnStopped: async () => {},
          withdraw: async () => {}
        }
      }
    })
  })
  let hostObj = buildHost()
  hostMock.mockImplementation(async () => hostObj)
  hostRegistryMock.mockImplementation(() => hostObj)

  const coldRestart = () => {
    db.close()
    exits = simulatedExits()
    live = new Set<string>()
    refused = new Set<string>()
    db = new OrchestrationDb(dbPath)
    groups = makeGroups()
    installWorkspaceHost(db, authority)
    hostObj = buildHost()
  }

  // Round 1: bind dirA -> D41 with depth-3 worker tree (parent -> child -> grand -> greatGrand)
  await setWorkspace(groups, authority, groupId, { serviceId, kind: 'folder', id: folderA }, 0)
  const d41 = groups.store.append({
    id: 'D41',
    groupId,
    author: { kind: 'owner' },
    text: 'root D41',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
  })
  const sid1 = d41.turns[0].sessionId
  const child = `bot-workspace-worker-${randomUUID()}`
  const grand = `bot-workspace-worker-${randomUUID()}`
  const greatGrand = `bot-workspace-worker-${randomUUID()}`
  db.bindBotGroupWorker('dc', 'D41Rose')
  db.bindBotGroupWorker('dg', 'D41Rose')
  db.bindBotGroupWorker('dgg', 'D41Rose')
  db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)').run(child, sid1, 'dc')
  db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)').run(grand, child, 'dg')
  db.db
    .prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)')
    .run(greatGrand, grand, 'dgg')
  for (const s of [sid1, child, grand, greatGrand]) {
    records.set(s, {
      provider: 'codex',
      permissionMode: 'ask',
      lease: { runtimeFence: 1 },
      launchDirectory: dirA
    })
    live.add(s)
  }
  refused.add(greatGrand)

  let ticket1 = ''
  await expect(
    setWorkspace(
      groups,
      authority,
      groupId,
      { serviceId, kind: 'folder', id: folderA },
      1,
      [rose.sessionId],
      async (ticket) => {
        ticket1 = ticket
        await finishSeatRestriction(groups, groupId, ticket)
      }
    )
  ).rejects.toThrow()

  // Persist durable exit proof for greatGrand, then perform TRUE COLD RESTART + startup recovery
  const ggRow = db.db
    .prepare(
      'SELECT generation, fence FROM bot_workspace_stop_instances WHERE ticket=? AND session=?'
    )
    .get(ticket1, greatGrand)
  recordWorkspaceExitProof(db, {
    sessionId: greatGrand,
    fence: Number(ggRow?.fence ?? 1),
    generation: String(ggRow?.generation ?? 'g'),
    rootExited: true,
    workloadExited: true
  })
  coldRestart()
  await recheckPendingRestrictionsOnStartup(groups)
  expect(
    db.db
      .prepare('SELECT pending FROM bot_workspace_restriction_tickets WHERE ticket=?')
      .get(ticket1)?.pending
  ).toBe(0)

  // Lift Round 1 restriction
  await setWorkspace(groups, authority, groupId, { serviceId, kind: 'folder', id: folderA }, 2, [])

  // Round 2: new post E43 -> restrict 2 -> unlock 2 -> lift 2
  const e43 = groups.store.append({
    id: 'E43',
    groupId,
    author: { kind: 'owner' },
    text: 'root E43',
    createdAt: 2,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'E43Rose' }]
  })
  const sid2 = e43.turns[0].sessionId
  records.set(sid2, {
    provider: 'codex',
    permissionMode: 'ask',
    lease: { runtimeFence: 1 },
    launchDirectory: dirA
  })
  live.add(sid2)
  await setWorkspace(
    groups,
    authority,
    groupId,
    { serviceId, kind: 'folder', id: folderA },
    3,
    [rose.sessionId],
    async (ticket) => {
      await finishSeatRestriction(groups, groupId, ticket)
    }
  )
  await setWorkspace(groups, authority, groupId, { serviceId, kind: 'folder', id: folderA }, 4, [])

  // After 2 full rounds + cold restart, D41 STILL gets valid resumeTicket and concurrent double approval writes EXACTLY ONCE!
  expect(resumeTicket(db, sid1, 'D41Rose')).toBe(ticket1)
  const offer = await resumeWorkspace(groups, { groupId, rootId: 'D41', operationId: 'D41Rose' })
  const outFile = join(dirA, 'd41.txt')
  writeFileSync(outFile, 'init|')
  let resumedSession = ''
  let writes = 0
  deliverResumeMock.mockImplementation(async (_g, _m, t) => {
    const r = await authorizeWorkspace(db, authority, t.sessionId)
    expect(r.target.path).toBe(dirA)
    resumedSession = t.sessionId
    writeFileSync(outFile, `${readFileSync(outFile, 'utf8')}ok|`)
    writes++
    return true
  })
  const both = await Promise.allSettled([
    resumeWorkspace(groups, {
      groupId,
      rootId: 'D41',
      operationId: 'D41Rose',
      approval: offer.approval
    }),
    resumeWorkspace(groups, {
      groupId,
      rootId: 'D41',
      operationId: 'D41Rose',
      approval: offer.approval
    })
  ])
  expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(both.filter((r) => r.status === 'rejected')).toHaveLength(1)
  expect(writes).toBe(1)
  expect(readFileSync(outFile, 'utf8')).toBe('init|ok|')

  // Verify resumed negative-revision session remains valid under verifiedSource even after another cold restart!
  coldRestart()
  expect(() => verifiedSource(db, db.getWorkspaceSession(resumedSession)!, 'D41')).not.toThrow()

  // Also verify inode swap on dirA invalidates workspaceActualVerified immediately
  db.db.prepare('DELETE FROM bot_workspace_unopened WHERE session_id=?').run(sid2)
  expect((await plannedGroupMessages(groups, [e43]))[0].turns[0].workspaceActualVerified).toBe(true)
  rmSync(dirA, { recursive: true, force: true })
  mkdirSync(dirA, { recursive: true })
  expect((await plannedGroupMessages(groups, [e43]))[0].turns[0].workspaceActualVerified).toBe(
    false
  )
  expect((await plannedGroupMessages(groups, [e43]))[0].turns[0].workspaceActual).toBeUndefined()
  // Also confirm recheckSeatRestriction with no pending tickets is a clean no-op
  expect(await recheckSeatRestriction(groups, groupId)).toEqual({ unlocked: true, tickets: [] })
})
