import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import {
  agyDirectLoginRevision,
  agyDirectSharedServerRevision,
  noteAgyDirectLoginChanged,
  observeAgyDirectLoginGrant,
  resetAgyDirectLoginRevisionForTesting
} from '../../antigravity/agy-direct-login-revision'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { restartIdleAgyChats } from '../../runtime/rpc/methods/accounts/antigravity-chat-backend'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { AcpLaunchGate, acpSpawnWindowKey } from '../launch/acp-launch-gate'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { AcpStructuredSessionAdapter } from '../session/acp-structured-session-adapter'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { AcpSharedServerPool } from './acp-shared-server-pool'
import { AcpSharedServerLease } from './acp-shared-server-lease'
import type { AcpSharedServerHost, AcpSharedServerProcess } from './acp-shared-server-types'

type ScriptedServer = {
  pid: number
  launch: ProviderProcessLaunch
  agent: AcpScriptedAgent
  process: AcpSharedServerProcess
}

function createScriptedProcess(
  launch: ProviderProcessLaunch,
  pid: number,
  options?: { asyncClose?: boolean }
): ScriptedServer {
  const agent = new AcpScriptedAgent()
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdout: agent.stdout,
    stdin: agent.stdin,
    stderr: new PassThrough()
  })
  const exitListeners = new Set<(exit: ProviderProcessExit) => void>()
  let rootVerdict: 'live' | 'exited' = 'live'
  let exitStatus: ProviderProcessExit | null = null
  const emitExit = (exit: ProviderProcessExit): void => {
    if (rootVerdict === 'exited') {
      return
    }
    rootVerdict = 'exited'
    exitStatus = exit
    agent.close()
    for (const listener of exitListeners) {
      listener(exit)
    }
  }
  const process: AcpSharedServerProcess = {
    child,
    get rootVerdict() {
      return rootVerdict
    },
    spawnAbsence: null,
    get lastCloseResult() {
      return rootVerdict === 'exited' ? { root: 'exited' as const, tree: 'exited' as const } : null
    },
    get exitStatus() {
      return exitStatus
    },
    stderrTail: () => '',
    onExit: (listener) => {
      if (exitStatus) {
        listener(exitStatus)
        return
      }
      exitListeners.add(listener)
    },
    close: async () => {
      if (options?.asyncClose) {
        await Promise.resolve()
        await Promise.resolve()
      }
      emitExit({ code: 0, signal: null, processless: false })
      return { root: 'exited', tree: 'exited' }
    }
  }
  return { pid, launch, agent, process }
}

function readSessionId(params: unknown): string {
  if (
    typeof params === 'object' &&
    params !== null &&
    'sessionId' in params &&
    typeof params.sessionId === 'string'
  ) {
    return params.sessionId
  }
  throw new Error('Expected sessionId in ACP frame params')
}

function installAcpHandlers(
  agent: AcpScriptedAgent,
  options?: {
    refuseCloseIds?: ReadonlySet<string>
    hangCloseIds?: ReadonlySet<string>
  }
): {
  nextSession: () => number
  closedIds: string[]
} {
  let sessionCounter = 0
  const closedIds: string[] = []
  agent.on('initialize', (req) =>
    agent.reply(req, {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } }
    })
  )
  const listedModels = {
    currentModelId: 'gemini-4-neon-high',
    availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
  }
  agent.on('session/new', (req) => {
    sessionCounter += 1
    agent.reply(req, { sessionId: `sess-${sessionCounter}`, models: listedModels })
  })
  agent.on('session/resume', (req) => agent.reply(req, { models: listedModels }))
  agent.on('session/prompt', (req) => agent.reply(req, { stopReason: 'end_turn' }))
  agent.confirmConfigOptions([])
  agent.on('session/close', (req) => {
    const sid = readSessionId(req.params)
    closedIds.push(sid)
    if (options?.hangCloseIds?.has(sid)) {
      return
    }
    if (options?.refuseCloseIds?.has(sid)) {
      agent.fail(req, -32000, 'close-refused')
      return
    }
    agent.reply(req, {})
  })
  return { nextSession: () => sessionCounter, closedIds }
}

function hostAccountHome(path: string): AgentSessionAccountHome {
  return { variable: 'GEMINI_HOME', path }
}

const unusedConnect: AcpStructuredSessionAdapterDeps['connect'] = () => {
  throw new Error('should use sharedServerPool')
}

function acquireInput(sessionId: string): StructuredAgentSessionAcquireInput {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scripted acquire only reads identity, fence, spawnToken, and events sink
  return {
    identity: { sessionId },
    fence: 1,
    spawnToken: `tok-${sessionId}`,
    events: { tryAppendTransition: () => ({ accepted: true }) }
  } as unknown as StructuredAgentSessionAcquireInput
}

function createTestAdapter(input: {
  home: string
  pool: AcpSharedServerPool
  gate?: AcpLaunchGate
  resumeFor?: (sessionId?: string) => string | null
}) {
  const accountHome = hostAccountHome(join(input.home, '.gemini'))
  const spec = {
    ...ANTIGRAVITY_LAUNCH_SPEC,
    sharedServer: true as const,
    sharedToolProcess: {
      publishSessionEnv: async () => async () => undefined,
      sessionEnvGap: async () => null
    },
    prepareSessionStore: undefined,
    launchGate: input.gate,
    account: { ...ANTIGRAVITY_LAUNCH_SPEC.account, prepare: async () => undefined },
    launchAccount: {
      ...ANTIGRAVITY_LAUNCH_SPEC.launchAccount,
      atLaunch: async () => '',
      current: () => '',
      target: () => ''
    }
  }
  const buildLaunch = (sessionId?: string): AcpStructuredLaunch => {
    const resumeId = input.resumeFor?.(sessionId) ?? null
    return {
      spec,
      accountHome,
      command: 'agy',
      prefixArgs: [],
      args: ['acp'],
      cwd: input.home,
      env: { HOME: input.home },
      envToDelete: [],
      fullAccess: false,
      resume: resumeId
        ? { sessionId: resumeId, key: resumeId, mayBeUnsaved: async () => false, lossKeys: [] }
        : null
    }
  }
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    dataDirectory: input.home,
    resolveLaunch: async (req) => buildLaunch(req.identity.sessionId),
    readLaunch: async (identity) => buildLaunch(identity.sessionId),
    connect: unusedConnect,
    sharedServerPool: input.pool,
    readProcessStartTime: async () => 1
  })
  return { adapter, accountHome, spec }
}

const dirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  resetAgyDirectLoginRevisionForTesting()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('STA-22445: unproven session/close retires shared ACP root and frees reopen & spawn window', () => {
  it('retires and stops a solo shared server on refused or timed-out session/close and unblocks immediate reopen', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-sta-22445-solo-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    const refuseCloseIds = new Set(['reopen-me'])
    const hangCloseIds = new Set(['hang-me'])

    const pool = new AcpSharedServerPool({
      idleStopMs: 60_000,
      sessionCloseTimeoutMs: 25,
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 51_000 + spawned.length, { asyncClose: true })
        installAcpHandlers(entry.agent, { refuseCloseIds, hangCloseIds })
        spawned.push(entry)
        return entry.process
      }
    })
    const open = () =>
      pool.open({
        agent: 'antigravity',
        dataDirectory: home,
        version: '1.5.22',
        launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
        options: {}
      })

    // 1. Refused session/close on a solo lease retires & stops S0 cleanly and unblocks reopen on S1.
    const lease1 = await open()
    await lease1.start({ cwd: home, mcpServers: [], sessionId: 'reopen-me', preferResume: true })
    expect(await lease1.close()).toBe(true)
    expect(spawned[0]!.process.rootVerdict).toBe('exited')

    const reopened = await open()
    expect(spawned).toHaveLength(2)
    expect(reopened.pid).toBe(spawned[1]!.pid)
    await expect(
      reopened.start({ cwd: home, mcpServers: [], sessionId: 'reopen-me', preferResume: true })
    ).resolves.toMatchObject({ sessionId: 'reopen-me' })
    refuseCloseIds.clear()
    expect(await reopened.close()).toBe(true)

    // 2. Timed-out session/close on a solo lease retires & stops S1 cleanly and unblocks reopen on S2.
    const lease2 = await open()
    await lease2.start({ cwd: home, mcpServers: [], sessionId: 'hang-me', preferResume: true })
    expect(await lease2.close()).toBe(true)
    expect(spawned[1]!.process.rootVerdict).toBe('exited')

    const reopenedAfterTimeout = await open()
    expect(spawned).toHaveLength(3)
    expect(reopenedAfterTimeout.pid).toBe(spawned[2]!.pid)
    hangCloseIds.clear()
    await expect(
      reopenedAfterTimeout.start({
        cwd: home,
        mcpServers: [],
        sessionId: 'hang-me',
        preferResume: true
      })
    ).resolves.toMatchObject({ sessionId: 'hang-me' })
    expect(await reopenedAfterTimeout.close()).toBe(true)
    await pool.closeAll()
  })

  it('keeps live sibling running on retired root, stops root immediately once last sibling closes, and never wedges same-account spawn window', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-sta-22445-sibling-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    const refuseCloseIds = new Set(['wedged-sess'])

    const gate = new AcpLaunchGate('Antigravity')
    const pool = new AcpSharedServerPool({
      idleStopMs: 60_000,
      sessionCloseTimeoutMs: 25,
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 52_000 + spawned.length, { asyncClose: true })
        installAcpHandlers(entry.agent, { refuseCloseIds })
        spawned.push(entry)
        return entry.process
      }
    })
    const { adapter, accountHome, spec } = createTestAdapter({
      home,
      pool,
      gate,
      resumeFor: (sessionId) => (sessionId === 'chat-fail' ? 'wedged-sess' : null)
    })

    // 1. Live sibling lease stays running on S0 while chat-fail hits refused session/close during open cleanup.
    const openDirect = () =>
      pool.open({
        agent: 'antigravity',
        dataDirectory: home,
        accountKey: '',
        loginRevision: () => spec.launchAccount.directLoginRevision(),
        sharedToolProvider: 'antigravity',
        launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
        options: {}
      })
    const sibling = await openDirect()
    await sibling.start({
      cwd: home,
      mcpServers: [],
      sessionId: 'live-sibling',
      preferResume: true
    })

    // Acquire chat-fail on S0 (holds same-account spawn window), start resume of wedged-sess,
    // and abort before open finishes so closeSession hits refused session/close while live sibling runs!
    const acq = await adapter.acquire(acquireInput('chat-fail'))
    expect(acq.process.pid).toBe(spawned[0]!.pid)

    // Delay session/resume so we abort right after session/resume binds wedged-sess (before releaseSpawnWindow).
    let resumeFrame: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0] | null = null
    spawned[0]!.agent.on('session/resume', (req) => {
      if (readSessionId(req.params) === 'wedged-sess') {
        resumeFrame = req
        return
      }
      spawned[0]!.agent.reply(req, {})
    })
    const openAbort = new AbortController()
    const openPromise = adapter
      .open({
        sessionId: 'chat-fail',
        fence: 1,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: openAbort.signal
      })
      .catch(() => undefined)
    await vi.waitFor(() => expect(resumeFrame).not.toBeNull())
    openAbort.abort()

    // Closing chat-fail hits refused session/close for wedged-sess while live sibling runs:
    // S0 drains (stays live for sibling), chat-fail stays unproven (returns false) until S0 exits,
    // AND the same-account spawn window frees immediately so unrelated chats open on fresh S1.
    expect(await adapter.closeSession('chat-fail')).toBe(false)
    await openPromise
    expect(spawned[0]!.process.rootVerdict).toBe('live')
    await expect(sibling.prompt([{ type: 'text', text: 'still alive' }])).resolves.toMatchObject({
      stopReason: 'end_turn'
    })

    // Unrelated chat opens immediately on fresh S1 while sibling STAYS OPEN on S0, and the
    // same-account spawn window is not wedged!
    const otherAcq = await adapter.acquire(acquireInput('chat-other'))
    expect(spawned).toHaveLength(2)
    expect(otherAcq.process.pid).toBe(spawned[1]!.pid)
    const otherOpen = await adapter.open({
      sessionId: 'chat-other',
      fence: 1,
      acquisitionGeneration: otherAcq.acquisitionGeneration,
      signal: new AbortController().signal
    })
    expect(otherOpen.link?.handle.nativeId).toBe('sess-1')

    const windowRelease = await Promise.race([
      gate.enterSpawnWindow(acpSpawnWindowKey(accountHome)),
      Promise.resolve('blocked' as const)
    ])
    expect(windowRelease).not.toBe('blocked')
    if (typeof windowRelease === 'function') {
      windowRelease()
    }

    // Sibling is STILL running cleanly on drained S0, and closing sibling immediately stops S0
    // (ignoring 60s idle grace), which proves chat-fail's exit and lets chat-fail reopen cleanly.
    expect(spawned[0]!.process.rootVerdict).toBe('live')
    await expect(
      sibling.prompt([{ type: 'text', text: 'still ok after unrelated open' }])
    ).resolves.toMatchObject({
      stopReason: 'end_turn'
    })
    expect(await sibling.close()).toBe(true)
    await vi.waitFor(() => expect(spawned[0]!.process.rootVerdict).toBe('exited'))
    expect(await adapter.closeSession('chat-fail')).toBe(true)

    refuseCloseIds.clear()
    const reopenedAcq = await adapter.acquire(acquireInput('chat-fail'))
    expect(reopenedAcq.process.pid).toBe(spawned[1]!.pid)
    const reopenedOpen = await adapter.open({
      sessionId: 'chat-fail',
      fence: 1,
      acquisitionGeneration: reopenedAcq.acquisitionGeneration,
      signal: new AbortController().signal
    })
    expect(reopenedOpen.link?.handle.nativeId).toBe('wedged-sess')
    expect(await adapter.closeSession('chat-other')).toBe(true)
    expect(await adapter.closeSession('chat-fail')).toBe(true)
    await adapter.closeAll()
  })

  it('resets closingPromise and notifies host if closeSharedLease rejects on a retired server', async () => {
    let detachedCount = 0
    let throwOnce = true
    const host: AcpSharedServerHost = {
      pid: 52_500,
      spawned: Promise.resolve(),
      closed: false,
      loginInvalidated: false,
      authRetired: false,
      exited: false,
      hasActiveLeases: false,
      spawnAbsence: null,
      exitStatus: null,
      lastCloseResult: null,
      lostBeforeExit: undefined,
      stderrTail: () => '',
      initialize: async () => ({ protocolVersion: ACP_PROTOCOL_VERSION }),
      authenticate: async () => ({}),
      invoke: async () => {
        throw new Error('unused')
      },
      requestRaw: async () => ({}),
      notify: async () => {},
      abandonRequests: () => {},
      beginSessionCreate: () => {},
      endSessionCreate: () => {},
      registerSession: () => [],
      unregisterSession: () => {},
      reserveClosingSession: () => true,
      releaseClosingSession: () => {},
      retireIfSolo: () => {},
      retireForOrphan: () => {},
      drain: () => {},
      retireForUnprovenClose: async () => false,
      waitForStop: async () => false,
      onLeaseDetached: () => {
        detachedCount += 1
      },
      releaseLease: () => {
        if (throwOnce) {
          throwOnce = false
          throw new Error('boom-during-release')
        }
      }
    }
    const lease = new AcpSharedServerLease(host, {})
    await expect(lease.close()).rejects.toThrow('boom-during-release')
    // Rejection handler must still notify host.onLeaseDetached so a retired solo root can stop.
    expect(detachedCount).toBe(1)
    // closingPromise was reset so a subsequent close() succeeds cleanly instead of staying rejected.
    expect(await lease.close()).toBe(true)
  })

  it('drains on unresolved session/new timeout with a live sibling so new same-key opens do not park', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-sta-22445-unres-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    let holdNew = true
    let receivedHeldNew = false
    const pool = new AcpSharedServerPool({
      idleStopMs: 60_000,
      sessionCloseTimeoutMs: 20,
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 52_700 + spawned.length, { asyncClose: true })
        installAcpHandlers(entry.agent)
        entry.agent.on('session/new', (req) => {
          if (holdNew) {
            receivedHeldNew = true
            return
          }
          entry.agent.reply(req, { sessionId: 'fresh-after-drain' })
        })
        spawned.push(entry)
        return entry.process
      }
    })
    const open = () =>
      pool.open({
        agent: 'antigravity',
        dataDirectory: home,
        launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
        options: {}
      })

    const sibling = await open()
    const hung = await open()
    const hungStart = hung.start({ cwd: home, mcpServers: [] }).catch(() => undefined)
    await vi.waitFor(() => expect(receivedHeldNew).toBe(true))
    expect(await hung.close()).toBe(false)
    await hungStart

    // S0 is draining (live for sibling), so a new same-key open immediately spawns S1 without parking.
    expect(spawned[0]!.process.rootVerdict).toBe('live')
    holdNew = false
    const fresh = await open()
    expect(spawned).toHaveLength(2)
    expect(fresh.pid).toBe(spawned[1]!.pid)
    await expect(fresh.start({ cwd: home, mcpServers: [] })).resolves.toMatchObject({
      sessionId: 'fresh-after-drain'
    })

    // Closing the last live sibling stops drained S0 immediately (ignoring 60s idle grace).
    expect(await sibling.close()).toBe(true)
    await vi.waitFor(() => expect(spawned[0]!.process.rootVerdict).toBe('exited'))
    expect(await fresh.close()).toBe(true)
    await pool.closeAll()
  })
})

describe('STA-22446: direct agy login change reopens Antigravity chats on a fresh shared ACP process', () => {
  it('retires old-login shared servers immediately and routes reopens to a fresh process both within 60s idle grace and while a busy sibling runs', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-sta-22446-'))
    dirs.push(home)
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    const spawned: ScriptedServer[] = []

    const pool = new AcpSharedServerPool({
      idleStopMs: 60_000,
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 53_000 + spawned.length, { asyncClose: true })
        installAcpHandlers(entry.agent)
        spawned.push(entry)
        return entry.process
      }
    })
    const { adapter } = createTestAdapter({ home, pool })

    const acquire = (sessionId: string) => adapter.acquire(acquireInput(sessionId))

    // 1. Within 60s idle grace: chat-1 opens on S0, closes (idle), noteAgyDirectLoginChanged() ALONE
    // stops S0 immediately (does not linger 60s) and reopen starts fresh S1.
    const first = await acquire('chat-1')
    expect(spawned).toHaveLength(1)
    expect(first.process.pid).toBe(spawned[0]!.pid)
    expect(await adapter.closeSession('chat-1')).toBe(true)
    expect(spawned[0]!.process.rootVerdict).toBe('live')

    noteAgyDirectLoginChanged()

    await vi.waitFor(() => expect(spawned[0]!.process.rootVerdict).toBe('exited'))
    const reopened = await acquire('chat-1')
    expect(spawned).toHaveLength(2)
    expect(reopened.process.pid).toBe(spawned[1]!.pid)

    // 2. While busy sibling chat-1 keeps S1 alive, noteAgyDirectLoginChanged() ALONE drains S1:
    // chat-2 immediately opens on fresh S2 (never lands on old-login S1),
    // and once busy chat-1 finishes and closes, retired S1 exits immediately (no 60s linger).
    noteAgyDirectLoginChanged()
    expect(spawned[1]!.process.rootVerdict).toBe('live')

    const freshChat = await acquire('chat-2')
    expect(spawned).toHaveLength(3)
    expect(freshChat.process.pid).toBe(spawned[2]!.pid)

    expect(await adapter.closeSession('chat-1')).toBe(true)
    await vi.waitFor(() => expect(spawned[1]!.process.rootVerdict).toBe('exited'))

    // 3. In-app sign-in calling restartIdleAgyChats before directLoginRevision bumps still retires S2 immediately once idle,
    // without touching an unrelated API-key shared server (accountKey: undefined).
    const apiKeyLease = await pool.open({
      agent: 'antigravity',
      dataDirectory: home,
      authSignature: JSON.stringify({ method: 'gemini-api-key' }),
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      options: {}
    })
    expect(spawned).toHaveLength(4)
    expect(await apiKeyLease.close()).toBe(true)

    expect(await adapter.closeSession('chat-2')).toBe(true)
    expect(spawned[2]!.process.rootVerdict).toBe('live')
    restartIdleAgyChats({ runtime: 'host' })
    await vi.waitFor(() => expect(spawned[2]!.process.rootVerdict).toBe('exited'))
    expect(spawned[3]!.process.rootVerdict).toBe('live')

    // 4. Saved-account busy sibling: restartIdleAgyChats drains without changing key, so a new chat
    // on the same saved account immediately starts fresh without parking behind the busy turn.
    const savedBusy = await pool.open({
      agent: 'antigravity',
      dataDirectory: home,
      accountKey: 'acct-1',
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      options: {}
    })
    expect(spawned).toHaveLength(5)
    restartIdleAgyChats({ runtime: 'host' })
    expect(spawned[4]!.process.rootVerdict).toBe('live')

    const savedFresh = await pool.open({
      agent: 'antigravity',
      dataDirectory: home,
      accountKey: 'acct-1',
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      options: {}
    })
    expect(spawned).toHaveLength(6)
    expect(savedFresh.pid).toBe(spawned[5]!.pid)
    expect(await savedBusy.close()).toBe(true)
    await vi.waitFor(() => expect(spawned[4]!.process.rootVerdict).toBe('exited'))
    expect(await savedFresh.close()).toBe(true)

    // 5. Pending saved-account start hit by restartIdleAgyChats mid-start must not be pooled or attached.
    let retiredMidStart = false
    const pendingLease = await pool.open({
      agent: 'antigravity',
      dataDirectory: home,
      accountKey: 'acct-pending',
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      options: {},
      onServerSpawned: () => {
        if (!retiredMidStart) {
          retiredMidStart = true
          restartIdleAgyChats({ runtime: 'host' })
        }
      }
    })
    expect(spawned).toHaveLength(8)
    expect(spawned[6]!.process.rootVerdict).toBe('exited')
    expect(pendingLease.pid).toBe(spawned[7]!.pid)
    expect(await pendingLease.close()).toBe(true)

    // 6. A direct login change mid-start must not drain or respawn a saved-account server.
    const savedUnaffected = await pool.open({
      agent: 'antigravity',
      dataDirectory: home,
      accountKey: 'acct-saved-unaffected',
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      options: {},
      onServerSpawned: () => noteAgyDirectLoginChanged()
    })
    expect(spawned).toHaveLength(9)
    expect(savedUnaffected.pid).toBe(spawned[8]!.pid)
    expect(spawned[8]!.process.rootVerdict).toBe('live')
    expect(await savedUnaffected.close()).toBe(true)

    // 7. STA-22538: Direct sign-out (observeAgyDirectLoginGrant(null)) retires idle and busy direct
    // servers without bumping agyDirectLoginRevision(), so new chats never reuse the old login.
    const revBeforeLogout = agyDirectLoginRevision()
    const serverRevBeforeLogout = agyDirectSharedServerRevision()
    observeAgyDirectLoginGrant('grant-signed-in')
    const revAfterSeed = agyDirectLoginRevision()
    const beforeLogoutChat = await acquire('chat-before-logout')
    expect(spawned).toHaveLength(10)
    expect(beforeLogoutChat.process.pid).toBe(spawned[9]!.pid)
    expect(await adapter.closeSession('chat-before-logout')).toBe(true)
    expect(spawned[9]!.process.rootVerdict).toBe('live')

    expect(observeAgyDirectLoginGrant(null)).toBe(false)
    expect(agyDirectLoginRevision()).toBe(revAfterSeed)
    expect(agyDirectLoginRevision()).toBe(revBeforeLogout)
    expect(agyDirectSharedServerRevision()).toBeGreaterThan(serverRevBeforeLogout)
    await vi.waitFor(() => expect(spawned[9]!.process.rootVerdict).toBe('exited'))

    const afterLogoutChat = await acquire('chat-after-logout')
    expect(spawned).toHaveLength(11)
    expect(afterLogoutChat.process.pid).toBe(spawned[10]!.pid)

    // While a busy chat holds S10, another sign-in -> sign-out transition drains S10 without
    // killing it and routes a new chat to fresh S11 via bumped directSharedServerRevision.
    observeAgyDirectLoginGrant('grant-signed-in-2')
    const busyOnSignedIn = await acquire('chat-busy-before-logout')
    expect(spawned).toHaveLength(12)
    expect(busyOnSignedIn.process.pid).toBe(spawned[11]!.pid)
    const revBeforeSecondLogout = agyDirectLoginRevision()
    expect(observeAgyDirectLoginGrant(null)).toBe(false)
    expect(agyDirectLoginRevision()).toBe(revBeforeSecondLogout)
    expect(spawned[11]!.process.rootVerdict).toBe('live')

    const freshAfterBusyLogout = await acquire('chat-fresh-after-busy-logout')
    expect(spawned).toHaveLength(13)
    expect(freshAfterBusyLogout.process.pid).toBe(spawned[12]!.pid)
    expect(await adapter.closeSession('chat-busy-before-logout')).toBe(true)
    await vi.waitFor(() => expect(spawned[11]!.process.rootVerdict).toBe('exited'))
    expect(await adapter.closeSession('chat-after-logout')).toBe(true)
    expect(await adapter.closeSession('chat-fresh-after-busy-logout')).toBe(true)

    await adapter.closeAll()
  })

  it('keeps the account spawn window held when a solo shared root fails to prove exit, and retries failed draining stops', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-sta-22445-unproven-root-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    const refuseCloseIds = new Set(['stuck-sess'])
    let refuseRootExit = true

    const gate = new AcpLaunchGate('Antigravity')
    const pool = new AcpSharedServerPool({
      idleStopMs: 60_000,
      sessionCloseTimeoutMs: 25,
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 54_000 + spawned.length, { asyncClose: true })
        installAcpHandlers(entry.agent, { refuseCloseIds })
        const realClose = entry.process.close
        entry.process.close = async () =>
          refuseRootExit ? { root: 'live' as const, tree: null } : realClose()
        spawned.push(entry)
        return entry.process
      }
    })
    const { adapter, accountHome } = createTestAdapter({
      home,
      pool,
      gate,
      resumeFor: () => 'stuck-sess'
    })

    // 1. Solo shared root whose session/close AND process.close() both fail MUST keep spawn window held!
    const acq = await adapter.acquire(acquireInput('chat-stuck'))
    let resumeFrame: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0] | null = null
    spawned[0]!.agent.on('session/resume', (req) => {
      resumeFrame = req
    })
    const openAbort = new AbortController()
    const openPromise = adapter
      .open({
        sessionId: 'chat-stuck',
        fence: 1,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: openAbort.signal
      })
      .catch(() => undefined)
    await vi.waitFor(() => expect(resumeFrame).not.toBeNull())
    openAbort.abort()

    expect(await adapter.closeSession('chat-stuck')).toBe(false)
    await openPromise
    expect(spawned[0]!.process.rootVerdict).toBe('live')

    const probeAbort = new AbortController()
    const probe = gate.enterSpawnWindow(acpSpawnWindowKey(accountHome), probeAbort.signal)
    const blockedProbe = await Promise.race([probe, Promise.resolve('blocked' as const)])
    expect(blockedProbe).toBe('blocked')
    probeAbort.abort()
    await expect(probe).rejects.toThrow()

    // Once root exit succeeds, closeSession proves exit and frees the spawn window.
    refuseRootExit = false
    expect(await adapter.closeSession('chat-stuck')).toBe(true)
    expect(spawned[0]!.process.rootVerdict).toBe('exited')
    const released = await Promise.race([
      gate.enterSpawnWindow(acpSpawnWindowKey(accountHome)),
      Promise.resolve('blocked' as const)
    ])
    expect(released).not.toBe('blocked')
    if (typeof released === 'function') {
      released()
    }

    // 2. Drained root whose final stop fails is promoted to failedStops so the next same-key open retries stopping it.
    const sib = await pool.open({
      agent: 'antigravity',
      dataDirectory: home,
      accountKey: 'acct-drain-fail',
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      options: {}
    })
    restartIdleAgyChats({ runtime: 'host' })
    refuseRootExit = true
    expect(await sib.close()).toBe(true)
    await vi.waitFor(() => expect(spawned[1]!.process.rootVerdict).toBe('live'))
    // Next same-key open hits failedStops and retries stopping S1 (failing with 'did not exit' while still unkillable).
    await expect(
      pool.open({
        agent: 'antigravity',
        dataDirectory: home,
        accountKey: 'acct-drain-fail',
        launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
        options: {}
      })
    ).rejects.toThrow(/did not exit/)
    refuseRootExit = false
    const recovered = await pool.open({
      agent: 'antigravity',
      dataDirectory: home,
      accountKey: 'acct-drain-fail',
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      options: {}
    })
    expect(spawned[1]!.process.rootVerdict).toBe('exited')
    expect(await recovered.close()).toBe(true)

    // 3. A server previously retired in 'guard' mode (e.g. empty sessionId on session/new) with a live
    // sibling must upgrade to 'drain' when a refused session/close hits retireForUnprovenClose, waking
    // any parked same-key opener immediately while keeping the live sibling running and leaving close unproven.
    let returnEmptyCreate = false
    const upgradeRefuseIds = new Set(['upgrade-refuse'])
    const upgradePool = new AcpSharedServerPool({
      idleStopMs: 60_000,
      sessionCloseTimeoutMs: 25,
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 55_000 + spawned.length, { asyncClose: true })
        installAcpHandlers(entry.agent, { refuseCloseIds: upgradeRefuseIds })
        entry.agent.on('session/new', (req) => {
          if (returnEmptyCreate) {
            returnEmptyCreate = false
            entry.agent.reply(req, { sessionId: '' })
            return
          }
          entry.agent.reply(req, { sessionId: 'ok-after-upgrade' })
        })
        spawned.push(entry)
        return entry.process
      }
    })
    const openUpgrade = (closedBeforeSpawn?: () => void) =>
      upgradePool.open({
        agent: 'antigravity',
        dataDirectory: home,
        accountKey: 'acct-upgrade',
        launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
        options: {},
        closedBeforeSpawn
      })
    const liveSib = await openUpgrade()
    const badOrphan = await openUpgrade()
    const refusedClose = await openUpgrade()
    await refusedClose.start({
      cwd: home,
      mcpServers: [],
      sessionId: 'upgrade-refuse',
      preferResume: true
    })
    returnEmptyCreate = true
    await expect(badOrphan.start({ cwd: home, mcpServers: [] })).rejects.toThrow(
      /Invalid ACP response/
    )
    // S_upgrade is now in 'guard' mode with liveSib active; a same-key opener parks on it.
    let parkedChecks = 0
    const parkedOpener = openUpgrade(() => {
      parkedChecks += 1
    })
    await vi.waitFor(() => expect(parkedChecks).toBeGreaterThanOrEqual(2))
    await Promise.resolve()
    expect(await Promise.race([parkedOpener, Promise.resolve('parked' as const)])).toBe('parked')

    // Refused session/close triggers retireForUnprovenClose -> upgrades guard-retired root to 'drain',
    // returns false while liveSib keeps the root alive, and wakes parkedOpener to spawn a fresh server!
    expect(await refusedClose.close()).toBe(false)
    const freshAfterUpgrade = await parkedOpener
    expect(freshAfterUpgrade.pid).not.toBe(liveSib.pid)
    expect(liveSib.closed).toBe(false)
    expect(await liveSib.close()).toBe(true)
    expect(await badOrphan.close()).toBe(true)
    await vi.waitFor(() => expect(refusedClose.exited).toBe(true))
    expect(await refusedClose.close()).toBe(true)

    // 4. Same guard -> drain upgrade via retireMatching/drainMatching (login invalidation) wakes a parked opener.
    const badOrphan2 = await openUpgrade()
    returnEmptyCreate = true
    await expect(badOrphan2.start({ cwd: home, mcpServers: [] })).rejects.toThrow(
      /Invalid ACP response/
    )
    let parkedLoginChecks = 0
    const parkedLoginOpener = openUpgrade(() => {
      parkedLoginChecks += 1
    })
    await vi.waitFor(() => expect(parkedLoginChecks).toBeGreaterThanOrEqual(2))
    await Promise.resolve()
    expect(await Promise.race([parkedLoginOpener, Promise.resolve('parked' as const)])).toBe(
      'parked'
    )

    upgradePool.retireMatching((s) => s.accountKey === 'acct-upgrade', 'all')
    const freshAfterLoginDrain = await parkedLoginOpener
    expect(freshAfterLoginDrain.pid).not.toBe(freshAfterUpgrade.pid)
    expect(freshAfterUpgrade.closed).toBe(false)
    expect(await freshAfterUpgrade.close()).toBe(true)
    expect(await freshAfterLoginDrain.close()).toBe(true)
    await upgradePool.closeAll()

    await adapter.closeAll()
  })
})
