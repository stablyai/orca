import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  setWorkspace,
  type WorkspaceTarget
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import { installWorkspaceHost } from './bot-workspace-execution'
import {
  finishSeatRestriction,
  inspectWorkspaceStopStatus,
  recheckPendingRestrictionsOnStartup,
  recheckSeatRestriction,
  reconcileWorkspaceReceipt
} from './workspace-seat-restriction'
import { plannedGroupMessages } from './workspace-plan'
import * as proofMod from './workspace-stop-proof'
import { endExitedStructuredAgentSessionChildUnderSerialize } from '../native-chat/agent-session-wire/termination/structured-agent-session-child-exit'
import { StructuredAgentSessionExitObservation } from '../native-chat/agent-session-wire/termination/structured-agent-session-exit-observation'
import { closeProviderProcess } from '../provider-process/provider-process-close'
import { createClaudeChildTreeReaper } from '../claude/child-process/claude-agent-sdk-exit-proof'
import { handleCodexSessionExit } from '../codex/structured/session-lifecycle/codex-structured-session-close'
import { recordWorkspaceLaunchEntity } from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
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

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    return (err as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

function createR5Env() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-guards-')))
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

  let exits = simulatedExits()
  let live = new Set<string>()
  let refused = new Set<string>()
  const records = new Map<
    string,
    {
      provider: string
      permissionMode: string
      lease: {
        runtimeFence: number
        ownerProcess?: {
          hostId: string
          pid: number
          processStartTimeMs: number | null
          spawnToken: string
        } | null
      }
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
    return { db, groups, hostObj }
  }

  return {
    dir,
    dirA,
    dirB,
    folderA,
    folderB,
    serviceId,
    groupId,
    rose,
    authority,
    get db() {
      return db
    },
    get groups() {
      return groups
    },
    get live() {
      return live
    },
    get refused() {
      return refused
    },
    records,
    coldRestart
  }
}

it('production async child exit automatically persists bot_workspace_exit_proofs (zero manual pre-insert) and unlocks after TRUE cold restart', async () => {
  const h = createR5Env()
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const d41 = h.groups.store.append({
    id: 'D41',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...h.rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
  })
  const sid = d41.turns[0].sessionId
  const grand = `bot-workspace-worker-${randomUUID()}`
  h.db.bindBotGroupWorker('disp-g', 'D41Rose')
  h.db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)').run(grand, sid, 'disp-g')
  for (const s of [sid, grand]) {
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
      [h.rose.sessionId],
      async (ticket) => {
        savedTicket = ticket
        await finishSeatRestriction(h.groups, h.groupId, ticket)
      }
    )
  ).rejects.toThrow()

  const grandRow = h.db.db
    .prepare(
      'SELECT generation, fence FROM bot_workspace_stop_instances WHERE ticket=? AND session=?'
    )
    .get(savedTicket, grand)
  expect(grandRow).toBeTruthy()

  // Spawn & cleanly finish a real short-lived Node process so its pid/pgid is genuinely dead (ESRCH)
  const shortProc = spawn(process.execPath, ['-e', 'process.exit(0)'], {
    detached: true,
    stdio: 'ignore'
  })
  await new Promise<void>((resolve) => shortProc.once('exit', () => resolve()))
  const deadPid = shortProc.pid!

  // Fire REAL production endExitedStructuredAgentSessionChildUnderSerialize — NO manual recordWorkspaceExitProof!
  const exitObs = new StructuredAgentSessionExitObservation()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  exitObs.record(undefined, 1_700_000_000_000, {
    processExit: { root: 'exited', workload: 'exited' },
    pgid: deadPid,
    descendantPids: [deadPid],
    inheritedPipeOnly: false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  } as never)
  const liveChild = {
    generation: String(grandRow!.generation),
    fence: Number(grandRow!.fence),
    phase: 'ready' as const,
    exitObservation: () => exitObs
  }
  const fakeSession = {
    child: liveChild,
    lastEndedChild: undefined,
    journal: {
      cursor: () => ({ seq: 1 }),
      reads: {
        input: async () => ({ submissions: [] }),
        pendingSubmissions: async () => []
      },
      queuedMessages: {
        pauses: async () => [],
        list: async () => [],
        failureHolds: async () => false
      }
    }
  }
  const { recordWorkspaceExitProof } =
    await import('../runtime/orchestration/db/bot-groups/bot-group-workspace-stops')
  await endExitedStructuredAgentSessionChildUnderSerialize(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      store: {
        getRecord: () => undefined,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
        updateRecord: async () => ({}) as never
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      sessions: new Map([[grand, fakeSession as never]]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      flushLifecycle: async () => ({ ok: true }) as never,
      generationEnded: () => {},
      serialize: async (_id, fn) => fn(),
      now: () => 1_700_000_000_000,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } as never,
      onWorkspaceChildExit: (proof: Parameters<typeof recordWorkspaceExitProof>[1]) =>
        recordWorkspaceExitProof(h.db, proof)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    } as never,
    grand,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    liveChild as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    { expected: true, reason: 'stopped', observedAt: 1_700_000_000_000 } as never
  )

  // Verify production exit chain persisted bot_workspace_exit_proofs automatically
  expect(
    h.db.db
      .prepare('SELECT workload_exited FROM bot_workspace_exit_proofs WHERE session_id=?')
      .get(grand)?.workload_exited
  ).toBe(1)

  // TRUE COLD RESTART: destroy memory, reopen SQLite, startup auto-recheck unlocks!
  const cold = h.coldRestart()
  await recheckPendingRestrictionsOnStartup(cold.groups)
  expect(
    cold.db.db
      .prepare('SELECT pending FROM bot_workspace_restriction_tickets WHERE ticket=?')
      .get(savedTicket)?.pending
  ).toBe(0)
})

it.skipIf(process.platform === 'win32')(
  'when main crashes BEFORE async exit writes, cold restart refuses unlock while real OS PID/PGID is alive and unlocks after OS tree exits',
  async () => {
    const h = createR5Env()
    await setWorkspace(
      h.groups,
      h.authority,
      h.groupId,
      { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
      0
    )
    const d41 = h.groups.store.append({
      id: 'D41',
      groupId: h.groupId,
      author: { kind: 'owner' },
      text: 'run',
      createdAt: 1,
      turns: [{ ...h.rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
    })
    const sid = d41.turns[0].sessionId
    const grand = `bot-workspace-worker-${randomUUID()}`
    h.db.bindBotGroupWorker('disp-g', 'D41Rose')
    h.db.db
      .prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)')
      .run(grand, sid, 'disp-g')

    // Spawn a REAL live OS Node subprocess in its own process group
    const proc = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'], {
      detached: true,
      stdio: 'ignore'
    })
    const realPid = proc.pid!
    onTestFinished(() => {
      try {
        process.kill(-realPid, 'SIGKILL')
      } catch {
        /* gone */
      }
    })
    h.records.set(sid, {
      provider: 'codex',
      permissionMode: 'ask',
      lease: { runtimeFence: 1, ownerProcess: null }
    })
    h.records.set(grand, {
      provider: 'codex',
      permissionMode: 'ask',
      lease: {
        runtimeFence: 1,
        ownerProcess: {
          hostId: 'local',
          pid: realPid,
          processStartTimeMs: 1_700_000_000_000,
          spawnToken: 'tok-local'
        }
      }
    })
    h.live.add(sid)
    h.live.add(grand)
    h.refused.add(grand)

    let savedTicket = ''
    await expect(
      setWorkspace(
        h.groups,
        h.authority,
        h.groupId,
        { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
        1,
        [h.rose.sessionId],
        async (ticket) => {
          savedTicket = ticket
          await finishSeatRestriction(h.groups, h.groupId, ticket)
        }
      )
    ).rejects.toThrow()

    // Confirm bot_workspace_exit_proofs has ZERO rows for grand (main crashed before async exit callback!)
    expect(
      h.db.db
        .prepare('SELECT count(*) AS n FROM bot_workspace_exit_proofs WHERE session_id=?')
        .get(grand)?.n
    ).toBe(0)

    // TRUE COLD RESTART #1 while real OS process is STILL ALIVE -> MUST refuse unlock!
    const cold1 = h.coldRestart()
    expect(isAlive(realPid)).toBe(true)
    await expect(recheckSeatRestriction(cold1.groups, h.groupId, savedTicket)).rejects.toThrow()
    expect(
      cold1.db.db
        .prepare('SELECT pending FROM bot_workspace_restriction_tickets WHERE ticket=?')
        .get(savedTicket)?.pending
    ).toBe(1)

    // Now kill the real OS process group and wait for ESRCH
    process.kill(-realPid, 'SIGKILL')
    await new Promise<void>((resolve) => proc.once('exit', () => resolve()))
    expect(isAlive(realPid)).toBe(false)

    // TRUE COLD RESTART #2 after real OS tree exited -> OS fallback verifies ESRCH and unlocks cleanly!
    const cold2 = h.coldRestart()
    await recheckPendingRestrictionsOnStartup(cold2.groups)
    expect(
      cold2.db.db
        .prepare('SELECT pending FROM bot_workspace_restriction_tickets WHERE ticket=?')
        .get(savedTicket)?.pending
    ).toBe(0)
  }
)

it.skipIf(process.platform === 'win32')(
  'fail-closed observeWorkspaceExit + real production closeProviderProcess & handleCodexSessionExit block 120ms non-inherited-pipe grandchild late write',
  async () => {
    // Part 1: Bare close missing pgid/descendantPids MUST fail-closed (verified === false!)
    const bareObs = new StructuredAgentSessionExitObservation()
    const bareChild = {
      generation: 'bare-1',
      fence: 1,
      phase: 'ready' as const,
      exitObservation: () => bareObs
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const capBare = proofMod.captureWorkspaceExit(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      bareChild as never,
      's-bare',
      'op-bare',
      1,
      'sc-bare'
    )
    expect(capBare).toBeTruthy()
    bareObs.record(undefined, 1_700_000_000_000, {
      processExit: { root: 'exited', workload: 'exited' }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    proofMod.observeWorkspaceExit(bareChild as never, 's-bare', 'op-bare')
    expect(capBare!.verified()).toBe(false)
    capBare!.release()

    // Part 2: Real 3-level pure Node subprocess tree via REAL closeProviderProcess + REAL handleCodexSessionExit
    const dir = mkdtempSync(join(tmpdir(), 'ws-tree-guard-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const workFile = join(dir, 'work.txt')
    const pidFile = join(dir, 'grand.pid')
    writeFileSync(workFile, 'seed-before-stop|')

    const grandScript = `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setTimeout(()=>{fs.appendFileSync(${JSON.stringify(workFile)},'late-grandchild-write');},120);`
    const childScript = `const {spawn}=require('node:child_process');const g=spawn(process.execPath,['-e',${JSON.stringify(grandScript)}],{stdio:'ignore'});g.unref();setTimeout(()=>{},5000);`
    const parentScript = `const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e',${JSON.stringify(childScript)}],{stdio:'pipe'});setTimeout(()=>{},5000);`

    const parent = spawn(process.execPath, ['-e', parentScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true
    })
    const pgid = parent.pid!
    onTestFinished(() => {
      try {
        process.kill(-pgid, 'SIGKILL')
      } catch {
        /* gone */
      }
    })

    let grandPid = 0
    await vi.waitFor(
      () => {
        const raw = readFileSync(pidFile, 'utf8').trim()
        expect(Number(raw)).toBeGreaterThan(0)
        grandPid = Number(raw)
      },
      { timeout: 3_000, interval: 10 }
    )
    expect(grandPid).toBeGreaterThan(0)
    expect(isAlive(grandPid)).toBe(true)

    // Step A: Capture real OS descendant tree with REAL createClaudeChildTreeReaper BEFORE killing root!
    let parentExited = false
    const exitPromise = new Promise<void>((resolve) =>
      parent.once('exit', () => {
        parentExited = true
        resolve()
      })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const realReaper = createClaudeChildTreeReaper(parent as never, {
      site: 'tree-real-reaper',
      exited: () => parentExited
    })
    await realReaper.capture()
    process.kill(parent.pid!, 'SIGKILL')
    await exitPromise
    expect(isAlive(grandPid)).toBe(true)

    const closeResRootOnly = await closeProviderProcess({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      child: parent as never,
      exitPromise,
      rootVerdict: () => 'exited',
      policy: { gracefulExitMs: 50, forcedExitMs: 50, selfExitIsClose: true },
      terminateTree: async () => 'unverifiable'
    })

    // Feed REAL closeResRootOnly through REAL handleCodexSessionExit -> StructuredAgentSessionExitObservation -> observeWorkspaceExit
    const obs1 = new StructuredAgentSessionExitObservation()
    const child1 = {
      generation: 'gen-l3-1',
      fence: 1,
      phase: 'ready' as const,
      exitObservation: () => obs1
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const cap1 = proofMod.captureWorkspaceExit(child1 as never, 'sess-l3', 'op-l3-1', 1, 'scope-l3')
    expect(cap1).toBeTruthy()
    const fakeConn1 = { pid: parent.pid, closeResult: closeResRootOnly, closed: true }
    const sessions1 = new Map([
      [
        'sess-l3',
        {
          connection: fakeConn1,
          ended: false,
          fence: 1,
          acquisitionGeneration: 'gen-l3-1',
          orcaClose: { requested: true, reason: new Error('stop') },
          turnOpenWaits: { releaseAll: () => {} },
          dispatchEchoes: { heldSends: () => new Set<string>(), clear: () => {} },
          events: { observeExit: obs1.record },
          backgroundTasks: { clear: () => {}, publishChildWork: () => {} },
          prompts: { clear: () => {} }
        }
      ]
    ])
    handleCodexSessionExit({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      sessions: sessions1 as never,
      sessionId: 'sess-l3',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      connection: fakeConn1 as never,
      error: new Error('stop'),
      closedByOrca: true
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    proofMod.observeWorkspaceExit(child1 as never, 'sess-l3', 'op-l3-1')
    // MUST REJECT false pipe-only exit while 120ms grandchild is still alive!
    expect(cap1!.verified()).toBe(false)
    cap1!.release()

    // Step B: Kill entire process group (-pgid) BEFORE 120ms timer fires; run REAL closeProviderProcess WITH tree verdict -> verified === true!
    try {
      process.kill(-pgid, 'SIGKILL')
    } catch {
      /* gone */
    }
    await vi.waitFor(() => expect(isAlive(grandPid)).toBe(false), { timeout: 2_000, interval: 10 })
    expect(isAlive(grandPid)).toBe(false)

    const closeResTree = await closeProviderProcess({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      child: parent as never,
      exitPromise,
      rootVerdict: () => 'exited',
      policy: { gracefulExitMs: 50, forcedExitMs: 50 },
      tree: realReaper,
      terminateTree: async () => 'exited'
    })
    const obs2 = new StructuredAgentSessionExitObservation()
    const child2 = {
      generation: 'gen-l3-2',
      fence: 1,
      phase: 'ready' as const,
      exitObservation: () => obs2
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const cap2 = proofMod.captureWorkspaceExit(child2 as never, 'sess-l3', 'op-l3-2', 1, 'scope-l3')
    expect(cap2).toBeTruthy()
    const fakeConn2 = { pid: parent.pid, closeResult: closeResTree, closed: true }
    const sessions2 = new Map([
      [
        'sess-l3',
        {
          connection: fakeConn2,
          ended: false,
          fence: 1,
          acquisitionGeneration: 'gen-l3-2',
          orcaClose: { requested: true, reason: new Error('stop') },
          turnOpenWaits: { releaseAll: () => {} },
          dispatchEchoes: { heldSends: () => new Set<string>(), clear: () => {} },
          events: { observeExit: obs2.record },
          backgroundTasks: { clear: () => {}, publishChildWork: () => {} },
          prompts: { clear: () => {} }
        }
      ]
    ])
    handleCodexSessionExit({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      sessions: sessions2 as never,
      sessionId: 'sess-l3',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      connection: fakeConn2 as never,
      error: new Error('stop'),
      closedByOrca: true
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    proofMod.observeWorkspaceExit(child2 as never, 'sess-l3', 'op-l3-2')
    expect(cap2!.verified()).toBe(true)
    cap2!.release()

    // ast-grep-ignore: test-no-real-time-wait -- waits past the 120ms real OS grandchild timer to verify zero late write after process-group kill
    await new Promise((r) => setTimeout(r, 150))
    expect(readFileSync(workFile, 'utf8')).toBe('seed-before-stop|')
  }
)

it('reconcileWorkspaceReceipt rejects unstored STORE_REFERENCE attachment and provenance mismatch before upgrading pending->stored', async () => {
  const h = createR5Env()
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const m1 = h.groups.store.append({
    id: 'M1',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...h.rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op1' }]
  })
  const sid = m1.turns[0].sessionId

  // Case 1: Reply contains unstored STORE_REFERENCE attachment -> MUST refuse upgrade to stored!
  h.db.db
    .prepare("INSERT INTO bot_workspace_receipts VALUES(?,?,?,?,?,?,'pending')")
    .run('op1', 't1', sid, 'M1', h.groupId, 'M1')
  h.groups.store.update({
    ...m1,
    turns: m1.turns.map((t) => ({
      ...t,
      reply: 'see agent-session-attachments/11111111-1111-4111-8111-111111111111/secret.png'
    }))
  })
  const attRes = await reconcileWorkspaceReceipt(h.groups, h.groupId, 'op1')
  expect(attRes.state).not.toBe('stored')
  expect(
    h.db.db.prepare('SELECT status FROM bot_workspace_receipts WHERE operation=?').get('op1')
      ?.status
  ).toBe('pending')

  // Case 2: Mismatched receipt message/session provenance -> MUST refuse upgrade to stored!
  const m2 = h.groups.store.append({
    id: 'M2',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run 2',
    createdAt: 2,
    turns: [{ ...h.rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op2' }]
  })
  h.db.db
    .prepare("INSERT INTO bot_workspace_receipts VALUES(?,?,?,?,?,?,'pending')")
    .run('op2', 't2', sid, 'M2', h.groupId, 'WRONG_MSG_ID')
  h.groups.store.update({
    ...m2,
    turns: m2.turns.map((t) => ({ ...t, reply: 'clean answer' }))
  })
  const badProv = await reconcileWorkspaceReceipt(h.groups, h.groupId, 'op2')
  expect(badProv.state).not.toBe('stored')
  expect(
    h.db.db.prepare('SELECT status FROM bot_workspace_receipts WHERE operation=?').get('op2')
      ?.status
  ).toBe('pending')

  // Case 3: Clean reply + exact matching provenance -> upgrades to stored!
  h.db.db.prepare('UPDATE bot_workspace_receipts SET message=? WHERE operation=?').run('M2', 'op2')
  const okRes = await reconcileWorkspaceReceipt(h.groups, h.groupId, 'op2')
  expect(okRes.state).toBe('stored')
  expect(
    h.db.db.prepare('SELECT status FROM bot_workspace_receipts WHERE operation=?').get('op2')
      ?.status
  ).toBe('stored')
})

it('records launch dev/ino for whitelisted non-original dirB, and inspectWorkspaceStopStatus blocks when host is missing', async () => {
  const h = createR5Env()
  await setWorkspace(
    h.groups,
    h.authority,
    h.groupId,
    { serviceId: h.serviceId, kind: 'folder', id: h.folderA },
    0
  )
  const m1 = h.groups.store.append({
    id: 'M1',
    groupId: h.groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...h.rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op1' }]
  })
  const sid = m1.turns[0].sessionId
  h.db.db.prepare('DELETE FROM bot_workspace_unopened WHERE session_id=?').run(sid)
  h.records.set(sid, {
    provider: 'codex',
    permissionMode: 'ask',
    lease: { runtimeFence: 1 },
    launchDirectory: h.dirB
  })

  // Record launch-moment dev/ino at launch time for whitelisted non-original dirB -> verified=true
  await recordWorkspaceLaunchEntity(h.db, sid, h.dirB)
  expect((await plannedGroupMessages(h.groups, [m1]))[0].turns[0].workspaceActualVerified).toBe(
    true
  )

  // Delete and recreate dirB (changes inode!) -> MUST now reject workspaceActualVerified=false!
  rmSync(h.dirB, { recursive: true, force: true })
  mkdirSync(h.dirB, { recursive: true })
  expect((await plannedGroupMessages(h.groups, [m1]))[0].turns[0].workspaceActualVerified).toBe(
    false
  )
  expect((await plannedGroupMessages(h.groups, [m1]))[0].turns[0].workspaceActual).toBeUndefined()

  // EDGE-2: When all 4 tables are empty AND host is missing (activity.uncertain=true), inspectWorkspaceStopStatus MUST report pending=true!
  hostRegistryMock.mockReturnValue(null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const status = (await inspectWorkspaceStopStatus(h.groups, h.groupId)) as Record<string, unknown>
  expect(status.pending).toBe(true)
  expect(status.hostUnavailable).toBe(true)
})
