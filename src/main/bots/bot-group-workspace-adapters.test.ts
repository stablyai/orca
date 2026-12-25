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
  recheckPendingRestrictionsOnStartup,
  recheckSeatRestriction
} from './workspace-seat-restriction'
import { plannedGroupMessages } from './workspace-plan'
import * as proofMod from './workspace-stop-proof'
import { StructuredAgentSessionExitObservation } from '../native-chat/agent-session-wire/termination/structured-agent-session-exit-observation'
import { closeProviderProcess } from '../provider-process/provider-process-close'
import { createClaudeChildTreeReaper } from '../claude/child-process/claude-agent-sdk-exit-proof'
import { endAcpStructuredSession } from '../acp/session/acp-session-ending'
import { closeClaudePublishedSession } from '../claude/structured/lifecycle/claude-structured-session-close'
import { observeClaudeSessionExit } from '../claude/structured/lifecycle/claude-structured-session-exit-lifecycle'
import { publishAttachedChild } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-attach-publish'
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

async function spawnDeadPid(): Promise<number> {
  const proc = spawn(process.execPath, ['-e', 'process.exit(0)'], {
    detached: true,
    stdio: 'ignore'
  })
  await new Promise<void>((resolve) => proc.once('exit', () => resolve()))
  return proc.pid!
}

it('Antigravity/ACP, Claude (close & unexpected exit), Pi, and managed-provider-process all pass real close to observeExit so fail-closed stop confirms cleanly', async () => {
  const deadPid = await spawnDeadPid()

  // (1) Antigravity / ACP endAcpStructuredSession passes real close to observeExit
  const acpObs = new StructuredAgentSessionExitObservation()
  const acpChild = {
    generation: 'acp-g1',
    fence: 1,
    phase: 'ready' as const,
    exitObservation: () => acpObs
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const acpCap = proofMod.captureWorkspaceExit(acpChild as never, 's-acp', 'op-acp', 1, 'sc-acp')
  expect(acpCap).toBeTruthy()
  endAcpStructuredSession(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    {
      sessionId: 's-acp',
      fence: 1,
      acquisitionGeneration: 'acp-g1',
      spec: { agent: 'antigravity' },
      ended: false,
      closeRequested: true,
      failureClose: null,
      journalClosed: 'closed',
      turns: { heldSends: new Set<string>(), end: () => {} },
      prompts: { clear: () => {} },
      lane: { apply: () => {}, flush: () => {}, dispose: () => {} },
      events: { observeExit: acpObs.record },
      connection: {
        pid: deadPid,
        exited: true,
        stderrTail: () => '',
        lastCloseResult: {
          root: 'exited',
          tree: 'exited',
          pgid: deadPid,
          descendantPids: [deadPid],
          inheritedPipeOnly: false
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    } as never,
    1_700_000_000_000,
    undefined
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  proofMod.observeWorkspaceExit(acpChild as never, 's-acp', 'op-acp')
  expect(acpCap!.verified()).toBe(true)
  acpCap!.release()

  // (2) Claude closeClaudePublishedSession passes real close to observeExit
  const claudeObs = new StructuredAgentSessionExitObservation()
  const claudeChild = {
    generation: 'cl-g1',
    fence: 1,
    phase: 'ready' as const,
    exitObservation: () => claudeObs
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const claudeCap = proofMod.captureWorkspaceExit(claudeChild as never, 's-cl', 'op-cl', 1, 'sc-cl')
  expect(claudeCap).toBeTruthy()
  const claudeSession = {
    providerSessionId: 'p1',
    fence: 1,
    acquisitionGeneration: 'cl-g1',
    delivery: { dispose: () => {} },
    prompts: { clear: () => [] },
    dispatchWaiters: [],
    childWork: { clear: () => {} },
    schedules: { clear: () => {} },
    backgroundTasks: { clear: () => {} },
    events: { observeExit: claudeObs.record },
    connection: {
      pid: deadPid,
      close: async () => true,
      exitVerdict: {
        root: 'exited' as const,
        tree: 'exited' as const,
        pgid: deadPid,
        descendantPids: [deadPid],
        inheritedPipeOnly: false
      }
    }
  }
  const claudeSessions = new Map([['s-cl', claudeSession]])
  await closeClaudePublishedSession({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    sessions: claudeSessions as never,
    sessionId: 's-cl'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  proofMod.observeWorkspaceExit(claudeChild as never, 's-cl', 'op-cl')
  expect(claudeCap!.verified()).toBe(true)
  claudeCap!.release()

  // (3) Claude observeClaudeSessionExit passes close (3rd arg)
  const claudeExitObs = new StructuredAgentSessionExitObservation()
  const claudeExitSession = {
    providerSessionId: 'p2',
    fence: 1,
    acquisitionGeneration: 'cl-g2',
    delivery: { dispose: () => {} },
    dispatchWaiters: [],
    prompts: { clear: () => [] },
    initialization: { startup: { opened: () => true } },
    events: { observeExit: claudeExitObs.record },
    connection: {
      pid: deadPid,
      close: async () => true,
      exitVerdict: {
        root: 'exited' as const,
        tree: 'exited' as const,
        pgid: deadPid,
        descendantPids: [deadPid],
        inheritedPipeOnly: false
      }
    }
  }
  const claudeExitMap = new Map([['s-cl2', claudeExitSession]])
  observeClaudeSessionExit(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      sessions: claudeExitMap as never,
      exits: new Map(),
      settledExitErrors: new Map(),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      endings: { record: () => {} } as never,
      deps: { now: () => 1_700_000_000_000 },
      emit: () => {}
    },
    's-cl2',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    { connection: claudeExitSession.connection } as never,
    new Error('exited')
  )
  expect(claudeExitObs.close?.pgid).toBe(deadPid)
  expect(claudeExitObs.close?.descendantPids).toContain(deadPid)

  // (4) Pi rpc-session.ts & managed-provider-process.ts static + behavioral checks
  const piSrc = readFileSync(join(process.cwd(), 'src/main/pi/rpc/rpc-session.ts'), 'utf8')
  expect(piSrc).not.toMatch(/observeExit\?\.\(\s*this\.heldSends\s*,\s*observedAt\s*\)/)
  const mppSrc = readFileSync(
    join(process.cwd(), 'src/main/provider-process/managed-provider-process.ts'),
    'utf8'
  )
  expect(mppSrc).not.toContain("{ root: 'exited', tree: null }")
})

it.skipIf(process.platform === 'win32')(
  'REAL production createClaudeChildTreeReaper implements real OS descendantPids() and closes 120ms non-inherited-pipe grandchild tree with zero late write',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ws-adapter-tree-'))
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

    // Use REAL production createClaudeChildTreeReaper — ZERO fake tree.descendantPids()!
    let parentExited = false
    const exitPromise = new Promise<void>((resolve) =>
      parent.once('exit', () => {
        parentExited = true
        resolve()
      })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const reaper = createClaudeChildTreeReaper(parent as never, {
      site: 'adapter-real-tree-reaper',
      exited: () => parentExited
    })
    await reaper.capture()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const descFn = (reaper as Record<string, unknown>).descendantPids as
      | (() => readonly number[])
      | undefined
    expect(typeof descFn).toBe('function')
    const captured = descFn!()
    expect(captured).toContain(parent.pid!)
    expect(captured).toContain(grandPid)

    // Now run REAL closeProviderProcess with the REAL reaper -> terminates entire tree including non-inherited-pipe grandchild!
    const closeRes = await closeProviderProcess({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      child: parent as never,
      exitPromise,
      rootVerdict: () => (parentExited ? 'exited' : 'live'),
      policy: { gracefulExitMs: 20, forcedExitMs: 500 },
      tree: reaper,
      terminateTree: async () => 'unverifiable'
    })
    expect(closeRes.root).toBe('exited')
    expect(closeRes.tree).toBe('exited')
    expect(closeRes.descendantPids).toContain(grandPid)
    expect(isAlive(grandPid)).toBe(false)

    // Feed closeRes through real ACP ending -> observeWorkspaceExit MUST verify true!
    const obs = new StructuredAgentSessionExitObservation()
    const acpChild = {
      generation: 'acp-gen-1',
      fence: 1,
      phase: 'ready' as const,
      exitObservation: () => obs
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const cap = proofMod.captureWorkspaceExit(acpChild as never, 's-l3', 'op-l3', 1, 'sc-l3')
    endAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      {
        sessionId: 's-l3',
        fence: 1,
        acquisitionGeneration: 'acp-gen-1',
        spec: { agent: 'antigravity' },
        ended: false,
        closeRequested: true,
        failureClose: null,
        journalClosed: 'closed',
        turns: { heldSends: new Set<string>(), end: () => {} },
        prompts: { clear: () => {} },
        lane: { apply: () => {}, flush: () => {}, dispose: () => {} },
        events: { observeExit: obs.record },
        connection: {
          pid: parent.pid,
          exited: true,
          stderrTail: () => '',
          lastCloseResult: closeRes
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      } as never,
      1_700_000_000_000,
      undefined
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    proofMod.observeWorkspaceExit(acpChild as never, 's-l3', 'op-l3')
    expect(cap!.verified()).toBe(true)
    cap!.release()

    // ast-grep-ignore: test-no-real-time-wait -- waits past the 120ms real OS grandchild timer to verify zero late write after process-group kill
    await new Promise((r) => setTimeout(r, 150))
    expect(readFileSync(workFile, 'utf8')).toBe('seed-before-stop|')
  }
)

it.skipIf(process.platform === 'win32')(
  'REAL publishAttachedChild populates child.pid/pgid AND bot-workspace-stop persists bot_workspace_process_handles from record.lease.ownerProcess (ZERO pidMeta injection)',
  async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-handle-')))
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

    // Spawn real OS Node subprocess in its own process group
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

    // (A) Verify REAL publishAttachedChild stamps child.pid & child.pgid from record.lease.ownerProcess
    const sessId = `bot-workspace-worker-${randomUUID()}`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const convMap = new Map([[sessId, { child: null as unknown, journal: {} }]])
    const attempt = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      candidate: null as { child: { pid?: number; pgid?: number } } | null,
      committed: false,
      startup: null,
      bound: {
        acquisitionGeneration: 'gen-pub-1',
        owner: 'acquired' as const,
        fence: 1,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
        journal: {} as never,
        current: null,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
        eventSink: { exitObservation: () => ({}) } as never
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      rewind: { kind: 'none' } as never
    }
    const sink = attempt.bound.eventSink
    await publishAttachedChild(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      {
        deps: {
          adapter: {},
          store: {
            getRecord: () => ({
              lease: {
                runtimeFence: 1,
                ownerProcess: {
                  hostId: 'local',
                  pid: realPid,
                  processStartTimeMs: 1_700_000_000_000,
                  spawnToken: 't1'
                }
              }
            })
          }
        },
        sessions: convMap,
        subscribers: { publish: () => {}, rebaseFence: () => {} },
        runtimeState: {
          adoptEventSink: () => {},
          startFlights: { takeLost: () => false, published: () => {}, takeExit: () => undefined },
          startupAttempts: { published: () => {} }
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      } as never,
      sessId,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      { journal: {} } as never,
      {
        bound: attempt.bound,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
        attempt: attempt as never,
        attemptSink: sink,
        fenceBefore: 1,
        startedFor: 'op1',
        recordOutcome: async () => {}
      }
    )
    expect(attempt.candidate?.child.pid).toBe(realPid)
    expect(attempt.candidate?.child.pgid).toBe(realPid)

    // (B) Verify bot-workspace-stop persists handle from record.lease.ownerProcess even when child.pid is absent (ZERO pidMeta!)
    const dirA = join(dir, 'west', 'same')
    mkdirSync(dirA, { recursive: true })
    const folderA = `folder:${randomUUID()}`
    const bots = [makeTestBot({ id: 'Rose', folderWorkspaceId: 'Rose' })]
    const makeGroups = () =>
      setup({
        bots: { enabled: () => true, assertEnabled: () => {}, list: () => bots },
        getOrchestrationDb: () => db,
        getExistingOrchestrationDbForReceipts: () => db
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
      resolve: () => ({ path: dirA, visible: true, local: true, isHome: false })
    }
    installWorkspaceHost(db, authority)
    await setWorkspace(groups, authority, groupId, { serviceId, kind: 'folder', id: folderA }, 0)
    const d41 = groups.store.append({
      id: 'D41',
      groupId,
      author: { kind: 'owner' },
      text: 'run',
      createdAt: 1,
      turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
    })
    const sid = d41.turns[0].sessionId
    const grand = `bot-workspace-worker-${randomUUID()}`
    db.bindBotGroupWorker('disp-g', 'D41Rose')
    db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)').run(grand, sid, 'disp-g')

    let exits = simulatedExits()
    let live = new Set<string>([sid, grand])
    let refused = new Set<string>([grand])
    const records = new Map<string, Record<string, unknown>>([
      [
        sid,
        { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1, ownerProcess: null } }
      ],
      [
        grand,
        {
          provider: 'codex',
          permissionMode: 'ask',
          lease: {
            runtimeFence: 1,
            ownerProcess: {
              hostId: 'local',
              pid: realPid,
              processStartTimeMs: 1_700_000_000_000,
              spawnToken: 'tok-g'
            }
          }
        }
      ]
    ])
    const buildHost = () => ({
      serialize: exits.serialize,
      reads: {
        // NOTE: returns raw simulated child WITHOUT any pidMeta injection!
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
        _c: unknown,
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

    let ticket1 = ''
    await expect(
      setWorkspace(
        groups,
        authority,
        groupId,
        { serviceId, kind: 'folder', id: folderA },
        1,
        [rose.sessionId],
        async (t) => {
          ticket1 = t
          await finishSeatRestriction(groups, groupId, t)
        }
      )
    ).rejects.toThrow()

    // Confirm bot_workspace_process_handles was populated purely from record.lease.ownerProcess!
    expect(
      db.db.prepare('SELECT pid FROM bot_workspace_process_handles WHERE session_id=?').get(grand)
        ?.pid
    ).toBe(realPid)

    // Cold restart #1 while real OS process is STILL alive -> refuses unlock!
    db.close()
    exits = simulatedExits()
    live = new Set()
    refused = new Set()
    db = new OrchestrationDb(dbPath)
    groups = makeGroups()
    installWorkspaceHost(db, authority)
    hostObj = buildHost()
    await expect(recheckSeatRestriction(groups, groupId, ticket1)).rejects.toThrow()

    // Kill real OS process group, Cold restart #2 -> unlocks cleanly!
    process.kill(-realPid, 'SIGKILL')
    await new Promise<void>((resolve) => proc.once('exit', () => resolve()))
    expect(isAlive(realPid)).toBe(false)
    db.close()
    db = new OrchestrationDb(dbPath)
    groups = makeGroups()
    installWorkspaceHost(db, authority)
    hostObj = buildHost()
    await recheckPendingRestrictionsOnStartup(groups)
    expect(
      db.db
        .prepare('SELECT pending FROM bot_workspace_restriction_tickets WHERE ticket=?')
        .get(ticket1)?.pending
    ).toBe(0)
  }
)

it('records bot_workspace_launch_entities at launch time (NOT lazy on read) and intercepts dirB inode swap BEFORE first UI read', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-launch-entity-')))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const dirA = join(dir, 'west', 'same')
  const dirB = join(dir, 'east', 'same')
  mkdirSync(dirA, { recursive: true })
  mkdirSync(dirB, { recursive: true })
  const folderAUuid = randomUUID()
  const folderBUuid = randomUUID()
  const folderA = `folder:${folderAUuid}`
  const bots = [makeTestBot({ id: 'Rose', folderWorkspaceId: 'Rose' })]
  const db = new OrchestrationDb(join(dir, 'p21.db'))
  onTestFinished(() => db.close())
  const { groups } = setup({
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
  })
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
      path: t.id === folderA ? dirA : dirB,
      visible: true,
      local: true,
      isHome: false
    })
  }
  installWorkspaceHost(db, authority)
  await setWorkspace(groups, authority, groupId, { serviceId, kind: 'folder', id: folderA }, 0)
  const m1 = groups.store.append({
    id: 'M1',
    groupId,
    author: { kind: 'owner' },
    text: 'run',
    createdAt: 1,
    turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'op1' }]
  })
  const sid = m1.turns[0].sessionId
  db.db.prepare('DELETE FROM bot_workspace_unopened WHERE session_id=?').run(sid)
  hostRegistryMock.mockReturnValue({
    deps: {
      store: {
        isSessionUnreadable: () => false,
        deletedChats: { hasSession: () => false },
        getRecord: () => ({ launchDirectory: dirB })
      }
    }
  })

  // Record launch entity at launch time (BEFORE any UI read!), then swap dirB inode BEFORE first UI read!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const stopsMod =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    (await import('../runtime/orchestration/db/bot-groups/bot-group-workspace-stops')) as Record<
      string,
      unknown
    >
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  const recordWorkspaceLaunchEntity = stopsMod.recordWorkspaceLaunchEntity as
    | ((conn: unknown, sessionId: string, launchDir: string) => Promise<void>)
    | undefined
  expect(typeof recordWorkspaceLaunchEntity).toBe('function')
  await recordWorkspaceLaunchEntity!(db, sid, dirB)

  // Swap dirB inode BEFORE plannedGroupMessages is ever called once!
  rmSync(dirB, { recursive: true, force: true })
  mkdirSync(dirB, { recursive: true })
  const firstRead = (await plannedGroupMessages(groups, [m1]))[0].turns[0]
  expect(firstRead.workspaceActualVerified).toBe(false)
  expect(firstRead.workspaceActual).toBeUndefined()

  // Also confirm workspace-plan.ts read path has ZERO INSERT into bot_workspace_launch_entities
  const planSrc = readFileSync(join(process.cwd(), 'src/main/bots/workspace-plan.ts'), 'utf8')
  expect(planSrc).not.toContain('INSERT')
})
