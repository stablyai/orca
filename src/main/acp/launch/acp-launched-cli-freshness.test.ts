import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { notifyAgentCliUpdateFinished } from '../../agent-cli-update/agent-cli-update-events'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { acpStructuredAgentDefinition } from '../session/acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../session/acp-structured-session-adapter'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import { acpLaunchSpecFor } from './acp-launch-registry'
import {
  AcpCliFreshnessTracker,
  observeAcpLaunchedCliInitialize,
  splitCliStampNote,
  withCliStampNote
} from './acp-launched-cli-freshness'
import { acpRelayLaunchIdentity } from '../process/acp-kept-agent'
import { AcpSharedServerPool } from '../shared-server/acp-shared-server-pool'
import {
  acpCliBinaryOutdatedForIdleSweep,
  acpCliUpgradeRestart
} from '../session/acp-child-relay-open-work'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

const EXE_NAME = process.platform === 'win32' ? 'agy.exe' : 'agy'

function fakeBinary(label: string): Buffer {
  const magic =
    process.platform === 'win32'
      ? Buffer.from([0x4d, 0x5a, 0x00, 0x00])
      : process.platform === 'darwin'
        ? Buffer.from([0xcf, 0xfa, 0xed, 0xfe])
        : Buffer.from([0x7f, 0x45, 0x4c, 0x46])
  return Buffer.concat([magic, Buffer.from(label)])
}

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

describe('AcpCliFreshnessTracker', () => {
  it('detects in-place agy rename to agy.<ts>.old + replacement via installDirectories PATH', async () => {
    const root = await makeTempDir('orca-acp-freshness-path-')
    const home = join(root, 'home')
    const installDir = join(home, '.gemini', 'bin')
    const emptyPath = join(root, 'empty-path')
    await Promise.all([
      mkdir(installDir, { recursive: true }),
      mkdir(emptyPath, { recursive: true })
    ])
    const binary = join(installDir, EXE_NAME)
    await writeFile(binary, fakeBinary('agy-v1.0.0'), { mode: 0o755 })

    let clock = 10_000
    const tracker = new AcpCliFreshnessTracker('antigravity', { now: () => clock })
    cleanups.push(async () => tracker.dispose())

    const spec = acpLaunchSpecFor('antigravity')!
    const launched = await tracker.captureLaunched({
      spec,
      command: 'agy',
      prefixArgs: [],
      cwd: root,
      env: { HOME: home, USERPROFILE: home, PATH: emptyPath },
      envToDelete: []
    })

    expect(launched.initialStamp).not.toBeNull()
    expect(await tracker.isOutdated(launched)).toBe(false)

    // Simulate Antigravity's in-place rename + replacement.
    await rename(binary, `${binary}.1700000001.old`)
    await writeFile(binary, fakeBinary('agy-v1.1.0-upgraded-payload'), { mode: 0o755 })
    clock += 1_000

    expect(await tracker.isOutdated(launched)).toBe(true)
  })

  it('fails closed on transient ENOENT and detects replacement as soon as the new binary lands', async () => {
    const root = await makeTempDir('orca-acp-freshness-enoent-')
    const binary = join(root, EXE_NAME)
    await writeFile(binary, fakeBinary('agy-v1.0.0'), { mode: 0o755 })

    let clock = 20_000
    const tracker = new AcpCliFreshnessTracker('antigravity', { now: () => clock })
    cleanups.push(async () => tracker.dispose())

    const spec = acpLaunchSpecFor('antigravity')!
    const launched = await tracker.captureLaunched({
      spec,
      command: binary,
      prefixArgs: [],
      cwd: root,
      env: {},
      envToDelete: []
    })

    // Rename old binary out of the way before writing the replacement (transient ENOENT).
    await rename(binary, `${binary}.1700000002.old`)
    clock += 1_000
    expect(await tracker.isOutdated(launched)).toBe(false)

    // Replacement lands immediately (no clock advance needed; null must not be cached).
    await writeFile(binary, fakeBinary('agy-v1.2.0-upgraded-payload'), { mode: 0o755 })
    expect(await tracker.isOutdated(launched)).toBe(true)
  })

  it('invalidates cached stamps on matching agent update events, ignores other agents, and unsubscribes on dispose', async () => {
    const root = await makeTempDir('orca-acp-freshness-events-')
    const binaryChanged = join(root, `changed-${EXE_NAME}`)
    const binaryUnchanged = join(root, `unchanged-${EXE_NAME}`)
    await Promise.all([
      writeFile(binaryChanged, fakeBinary('agy-v1'), { mode: 0o755 }),
      writeFile(binaryUnchanged, fakeBinary('agy-v1'), { mode: 0o755 })
    ])

    let clock = 30_000
    const tracker = new AcpCliFreshnessTracker('antigravity', { now: () => clock })
    cleanups.push(async () => tracker.dispose())

    const spec = acpLaunchSpecFor('antigravity')!
    const changed = await tracker.captureLaunched({
      spec,
      command: binaryChanged,
      prefixArgs: [],
      cwd: root,
      env: {},
      envToDelete: []
    })
    const unchanged = await tracker.captureLaunched({
      spec,
      command: binaryUnchanged,
      prefixArgs: [],
      cwd: root,
      env: {},
      envToDelete: []
    })

    // Populate the 500ms stamp cache.
    expect(await tracker.isOutdated(changed)).toBe(false)
    await rename(binaryChanged, `${binaryChanged}.old`)
    await writeFile(binaryChanged, fakeBinary('agy-v2-longer-payload'), { mode: 0o755 })

    // Still within 500ms TTL and another agent's update does not clear our cache.
    notifyAgentCliUpdateFinished('codex')
    expect(await tracker.isOutdated(changed)).toBe(false)

    // Matching agent update clears cache immediately; unchanged binary does not loop.
    notifyAgentCliUpdateFinished('antigravity')
    expect(await tracker.isOutdated(unchanged)).toBe(false)
    expect(await tracker.isOutdated(changed)).toBe(true)

    // After dispose, update events no longer increment epoch or invalidate listeners.
    const epochBeforeDispose = tracker.snapshot().updateEpoch
    tracker.dispose()
    notifyAgentCliUpdateFinished('antigravity')
    expect(tracker.snapshot().updateEpoch).toBe(epochBeforeDispose)
  })

  it('returns pending for reattached kept sessions until replay settles, skips them in idle sweep, and prevents stuck relay loops', async () => {
    const root = await makeTempDir('orca-acp-freshness-relay-')
    const binary = join(root, EXE_NAME)
    await writeFile(binary, fakeBinary('agy-v1.0.0'), { mode: 0o755 })

    const tracker = new AcpCliFreshnessTracker('antigravity', { now: () => 40_000 })
    cleanups.push(async () => tracker.dispose())

    const spec = acpLaunchSpecFor('antigravity')!
    const launched = await tracker.captureLaunched(
      {
        spec,
        command: binary,
        prefixArgs: [],
        cwd: root,
        env: {},
        envToDelete: [],
        version: '1.1.0'
      },
      { sessionId: 'chat-1', reattached: true, relayId: 'relay-1' }
    )
    observeAcpLaunchedCliInitialize(launched, {
      agentInfo: { name: 'agy', version: '1.0.0' }
    })

    let replayAcked = false
    const drainSharedServer = vi.fn()
    const sessions = new Map<string, AcpStructuredChild>([
      [
        'chat-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: freshness hooks read only ended, journalClosed, fence, launchedCli, and connection.kept/drainSharedServer.
        {
          ended: false,
          journalClosed: null,
          fence: 3,
          launchedCli: launched,
          connection: {
            drainSharedServer,
            kept: {
              get replayAcked() {
                return replayAcked
              },
              settleReplayForOutgrown: async () => replayAcked
            }
          }
        } as unknown as AcpStructuredChild
      ]
    ])

    const checkRestart = acpCliUpgradeRestart(sessions, tracker)
    const checkIdle = acpCliBinaryOutdatedForIdleSweep(sessions, tracker)

    // Unsettled replay: send path waits ('pending'), idle sweep skips (false).
    expect(await checkIdle('chat-1')).toBe(false)
    expect(await checkRestart('chat-1', 3, async () => false)).toBe('pending')
    expect(drainSharedServer).toHaveBeenCalledTimes(1)

    // Owed work defers restart.
    replayAcked = true
    expect(await checkRestart('chat-1', 3, async () => true)).toBe(false)

    // Once replay is settled and idle, both hooks report outdated.
    expect(await checkIdle('chat-1')).toBe(true)
    expect(await checkRestart('chat-1', 3, async () => false)).toBe(true)

    // Reattaching back onto the exact relay we just tried to retire must not loop.
    const stuckReopen = await tracker.captureLaunched(
      {
        spec,
        command: binary,
        prefixArgs: [],
        cwd: root,
        env: {},
        envToDelete: [],
        version: '1.1.0'
      },
      { sessionId: 'chat-1', reattached: true, relayId: 'relay-1' }
    )
    observeAcpLaunchedCliInitialize(stuckReopen, {
      agentInfo: { name: 'agy', version: '1.0.0' }
    })
    expect(await tracker.isOutdated(stuckReopen)).toBe(false)
  })

  it('persists spawn-time binary stamp in kept-relay launchNote and detects offline binary replacement without version probing', async () => {
    const root = await makeTempDir('orca-acp-freshness-kept-offline-')
    const binary = join(root, EXE_NAME)
    await writeFile(binary, fakeBinary('agy-v1.0.0'), { mode: 0o755 })

    let clock = 50_000
    const tracker = new AcpCliFreshnessTracker('antigravity', { now: () => clock })
    cleanups.push(async () => tracker.dispose())

    const spec = acpLaunchSpecFor('antigravity')!
    const launch = {
      spec,
      command: binary,
      prefixArgs: [],
      cwd: root,
      env: {},
      envToDelete: []
    }
    // Original Orca captures the stamp before spawning the daemon relay and persists it in launchNote.
    const preSpawnStamp = await tracker.readLaunchStamp(launch)
    expect(preSpawnStamp).toMatch(/^[0-9a-f]{16}$/)
    const relayIdentity = acpRelayLaunchIdentity(
      spec,
      { fullAccess: false, toolsKey: 'none' },
      'acct-a',
      preSpawnStamp
    )
    expect(relayIdentity.note).toBe(`ask tools=none account="acct-a" cli=${preSpawnStamp}`)
    expect(splitCliStampNote(relayIdentity.note)).toEqual({
      note: 'ask tools=none account="acct-a"',
      cliStamp: preSpawnStamp
    })
    // Account keys containing `cli=` or notes that would exceed the 128-char daemon cap stay safe.
    const embedded = 'ask tools=none account="a cli=0123456789abcdef"'
    expect(splitCliStampNote(embedded)).toEqual({ note: embedded, cliStamp: undefined })
    const longBase = `full-access-env tools=0123456789abcdef account="${'a'.repeat(70)}"`
    expect(withCliStampNote(longBase, preSpawnStamp)).toBe(longBase)

    // Binary is replaced while Orca is disconnected; the kept relay still runs the old binary.
    await rename(binary, `${binary}.1700000010.old`)
    await writeFile(binary, fakeBinary('agy-v1.1.0-offline-upgrade'), { mode: 0o755 })
    clock += 1_000

    // Reattaching skips version probing (`version` omitted) and inherits the persisted launchNote stamp.
    const restored = splitCliStampNote(relayIdentity.note).cliStamp
    const reattached = await tracker.captureLaunched(launch, {
      sessionId: 'chat-offline',
      reattached: true,
      relayId: 'relay-offline-1',
      initialStamp: restored
    })
    expect(reattached.initialStamp).toBe(preSpawnStamp)
    expect(await tracker.isOutdated(reattached)).toBe(true)

    // If retiring that relay fails and reopen lands back on the exact same relay, it must not loop.
    tracker.noteRelayRetired('chat-offline', 'relay-offline-1')
    const stuckSame = await tracker.captureLaunched(launch, {
      sessionId: 'chat-offline',
      reattached: true,
      relayId: 'relay-offline-1',
      initialStamp: restored
    })
    expect(await tracker.isOutdated(stuckSame)).toBe(false)
  })

  it('inherits the pooled shared server spawn-time stamp even when binary changes before attach or on later join', async () => {
    const root = await makeTempDir('orca-acp-freshness-pool-')
    const home = join(root, 'home')
    const installDir = join(home, '.gemini', 'bin')
    const emptyPath = join(root, 'empty-path')
    await Promise.all([
      mkdir(installDir, { recursive: true }),
      mkdir(emptyPath, { recursive: true })
    ])
    const binary = join(installDir, EXE_NAME)
    await writeFile(binary, fakeBinary('agy-v1.0.0'), { mode: 0o755 })

    let clock = 60_000
    const tracker = new AcpCliFreshnessTracker('antigravity', { now: () => clock })
    cleanups.push(async () => tracker.dispose())

    const spec = acpLaunchSpecFor('antigravity')!
    const launch = {
      spec,
      command: 'agy',
      prefixArgs: [],
      cwd: root,
      env: { HOME: home, USERPROFILE: home, PATH: emptyPath },
      envToDelete: []
    }
    const oldStamp = await tracker.readLaunchStamp(launch)
    expect(oldStamp).not.toBeNull()

    let spawnedServers = 0
    const upgradedDuringSpawn = rename(binary, `${binary}.1700000020.old`)
    // Reset so upgrade happens only inside spawnProcess below.
    await upgradedDuringSpawn
    await rename(`${binary}.1700000020.old`, binary)

    const pool = new AcpSharedServerPool({
      spawnProcess: () => {
        spawnedServers += 1
        // Simulate binary replacement landing right after the server spawns (before lease capture).
        void rename(binary, `${binary}.1700000021.old`).then(() =>
          writeFile(binary, fakeBinary('agy-v1.1.0-pooled-upgrade'), { mode: 0o755 })
        )
        const child = Object.assign(new EventEmitter(), {
          pid: 9000 + spawnedServers,
          stdout: new PassThrough(),
          stdin: new PassThrough(),
          stderr: new PassThrough()
        })
        let exited = false
        const exitListeners = new Set<
          (exit: {
            code: number | null
            signal: NodeJS.Signals | null
            processless: boolean
          }) => void
        >()
        return {
          child,
          get rootVerdict() {
            return exited ? ('exited' as const) : ('live' as const)
          },
          spawnAbsence: null,
          lastCloseResult: null,
          exitStatus: null,
          stderrTail: () => '',
          onExit: (listener) => {
            exitListeners.add(listener)
          },
          close: async () => {
            exited = true
            exitListeners.forEach((l) => l({ code: 0, signal: null, processless: false }))
            return { root: 'exited' as const, tree: 'exited' as const }
          }
        }
      }
    })
    cleanups.push(async () => {
      await pool.closeAll()
    })

    const openLease = (sessionId: string) =>
      pool.open({
        launch: { command: 'agy', args: [], cwd: root, env: launch.env, envToDelete: [] },
        sessionId,
        prefixArgs: [],
        options: {},
        agent: 'antigravity',
        dataDirectory: root,
        readCliStamp: () => tracker.readLaunchStamp(launch)
      })

    const lease1 = await openLease('chat-pool-1')
    expect(spawnedServers).toBe(1)
    expect(lease1.launchedCliStamp).toBe(oldStamp)

    // Wait for the simulated in-place replacement to finish on disk.
    await vi.waitFor(async () => {
      const current = await tracker.readLaunchStamp(launch)
      expect(current).not.toBeNull()
      expect(current).not.toBe(oldStamp)
    })

    // A second chat joining the existing pooled server (bare command -> unchanged generation key)
    // must inherit the server's original spawn-time stamp, not the new disk binary.
    const lease2 = await openLease('chat-pool-2')
    expect(spawnedServers).toBe(1)
    expect(lease2.launchedCliStamp).toBe(oldStamp)

    const launched1 = await tracker.captureLaunched(launch, {
      sessionId: 'chat-pool-1',
      initialStamp: lease1.launchedCliStamp
    })
    const launched2 = await tracker.captureLaunched(launch, {
      sessionId: 'chat-pool-2',
      initialStamp: lease2.launchedCliStamp
    })
    expect(await tracker.isOutdated(launched1)).toBe(true)
    expect(await tracker.isOutdated(launched2)).toBe(true)
  })

  it('defers CLI upgrade restart for OMP sessions with unknown or untracked background work', async () => {
    const root = await makeTempDir('orca-acp-freshness-omp-')
    const binary = join(root, EXE_NAME)
    await writeFile(binary, fakeBinary('omp-v1.0.0'), { mode: 0o755 })

    let clock = 70_000
    const tracker = new AcpCliFreshnessTracker('omp', { now: () => clock })
    cleanups.push(async () => tracker.dispose())

    const spec = acpLaunchSpecFor('omp')!
    const launched = await tracker.captureLaunched({
      spec,
      command: binary,
      prefixArgs: [],
      cwd: root,
      env: {},
      envToDelete: []
    })

    await rename(binary, `${binary}.1700000030.old`)
    await writeFile(binary, fakeBinary('omp-v1.1.0-upgraded'), { mode: 0o755 })
    clock += 1_000

    const idleWork = new Set<string>()
    let openWorkUntracked = true
    let addIdleWorkOnReplay = false
    const sessions = new Map<string, AcpStructuredChild>([
      [
        'omp-chat',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: freshness hooks inspect spec, ended, journalClosed, fence, launchedCli, lane.translator.idleWork, and connection.kept.
        {
          spec,
          ended: false,
          journalClosed: null,
          fence: 5,
          launchedCli: launched,
          lane: { translator: { idleWork } },
          connection: {
            kept: {
              get openWorkUntracked() {
                return openWorkUntracked
              },
              get replayAcked() {
                return true
              },
              settleReplayForOutgrown: async () => {
                if (addIdleWorkOnReplay) {
                  idleWork.add('bg-job-1')
                }
                return true
              }
            }
          }
        } as unknown as AcpStructuredChild
      ]
    ])

    const checkRestart = acpCliUpgradeRestart(sessions, tracker)

    // Untracked kept OMP attach holds retirement even when owesWork() is false.
    expect(await checkRestart('omp-chat', 5, async () => false)).toBe(false)

    // If replay surfaces unknown OMP idle work, re-check after replay settlement also holds retirement.
    openWorkUntracked = false
    addIdleWorkOnReplay = true
    expect(await checkRestart('omp-chat', 5, async () => false)).toBe(false)

    // Once tracked and no unknown background work remains, upgrade restart proceeds.
    addIdleWorkOnReplay = false
    idleWork.clear()
    expect(await checkRestart('omp-chat', 5, async () => false)).toBe(true)
  })
})

describe('AcpStructuredSessionAdapter CLI upgrade retirement', () => {
  it('retires an idle Antigravity child after agy -> agy.<ts>.old replacement and resumes on the upgraded binary', async () => {
    const root = await makeTempDir('orca-acp-adapter-upgrade-')
    const binary = join(root, EXE_NAME)
    await writeFile(binary, fakeBinary('agy-v1.0.0'), { mode: 0o755 })

    let clock = HOST_TEST_NOW
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'acct-a',
      accounts: [{ id: 'acct-a', email: 'a@example.com' }]
    })
    cleanups.push(async () => {
      AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    })
    const outgrownReasons: string[] = []
    const baseSpec = acpLaunchSpecFor('antigravity')!
    const spec = {
      ...baseSpec,
      resumePreference: 'resume' as const,
      account: {
        ...baseSpec.account,
        prepare: async () => ({ key: 'acct-a', target: 'acct-a' })
      }
    }
    const agents: AcpScriptedAgent[] = []
    let host: StructuredAgentSessionHost | undefined
    const configOptions = [
      {
        id: 'mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select' as const,
        currentValue: 'default',
        options: [{ value: 'default', name: 'Default' }]
      },
      {
        id: 'model',
        category: 'model',
        name: 'Model',
        type: 'select' as const,
        currentValue: 'gemini-4-neon',
        options: [{ value: 'gemini-4-neon', name: 'gemini-4-neon' }]
      }
    ]
    const launch = async (input?: {
      identity?: { providerHandle?: { nativeId: string } | null }
    }) => {
      const id = input?.identity?.providerHandle?.nativeId
      return {
        spec,
        command: binary,
        prefixArgs: [],
        args: [],
        cwd: root,
        env: {},
        envToDelete: [],
        fullAccess: false,
        resume: id
          ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] }
          : null
      }
    }
    const adapter = new AcpStructuredSessionAdapter({
      spec,
      resolveLaunch: launch,
      readLaunch: () => launch(),
      dataDirectory: root,
      readProcessStartTime: async () => 1,
      stopGraceMs: 1_000,
      now: () => clock,
      connect: (input, options) => {
        const next = new AcpScriptedAgent()
        const version = agents.length === 0 ? '1.0.0' : '1.1.0'
        next.on('initialize', (req) =>
          next.reply(req, {
            protocolVersion: 1,
            agentInfo: { name: 'agy', version },
            agentCapabilities: { sessionCapabilities: { resume: {} } }
          })
        )
        next.on('session/new', (frame) =>
          next.reply(frame, { sessionId: 'agy-session-1', configOptions })
        )
        next.on('session/resume', (frame) => next.reply(frame, { configOptions }))
        next.on('session/set_config_option', (frame) => next.reply(frame, { configOptions }))
        next.on('session/prompt', (frame) => next.reply(frame, { stopReason: 'end_turn' }))
        agents.push(next)
        return new FakeAcpChild(input, options, next)
      },
      onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
      onEvent: (event) => host?.handleAdapterEvent(event)
    })
    const registry = new StructuredAgentRegistry([
      { definition: acpStructuredAgentDefinition(spec), adapter }
    ])
    const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
    const rig = await createQueuedMessageTestRig({
      attach: {
        provider: 'antigravity',
        agent: 'antigravity',
        providerHandle: undefined,
        accountHome: { variable: 'GEMINI_HOME', path: join(root, 'account') }
      },
      hostDeps: {
        agents: registry,
        adapter: router,
        now: () => clock,
        logger: {
          warn: (_message, meta) => {
            if (meta?.scope === 'outgrown-child' && typeof meta.reason === 'string') {
              outgrownReasons.push(meta.reason)
            }
          },
          error: vi.fn()
        }
      }
    })
    host = rig.host
    cleanups.push(async () => {
      await router.closeAll()
      await rig.dispose()
      agents.forEach((scripted) => scripted.close())
    })

    // First turn starts agent #1 on v1.0.0.
    const first = rig.send('hello')
    expect(await first.result).toMatchObject({ ok: true })
    await vi.waitFor(async () => {
      expect(agents).toHaveLength(1)
      expect(agents[0]!.frames.some((frame) => frame.method === 'session/prompt')).toBe(true)
      expect(adapter.holdsDispatch(HOST_TEST_SESSION)).toBe(false)
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history.ok && !history.page.working).toBe(true)
    })
    expect(await adapter.isCliBinaryOutdatedForIdleSweep(HOST_TEST_SESSION)).toBe(false)

    // Upgrade agy in place: rename old binary to .old and write upgraded binary.
    await rename(binary, `${binary}.1700000099.old`)
    await writeFile(binary, fakeBinary('agy-v1.1.0-upgraded-binary-payload'), { mode: 0o755 })
    clock += 1_000

    expect(await adapter.isCliBinaryOutdatedForIdleSweep(HOST_TEST_SESSION)).toBe(true)

    // Second turn retires agent #1 via cli-upgrade and resumes session on agent #2.
    expect(await rig.send('after upgrade').result).toMatchObject({ ok: true })
    await vi.waitFor(() => {
      expect(agents).toHaveLength(2)
      expect(agents[1]!.frames.some((frame) => frame.method === 'session/resume')).toBe(true)
      expect(agents[1]!.frames.some((frame) => frame.method === 'session/prompt')).toBe(true)
    })
    expect(outgrownReasons).toEqual(['cli-upgrade'])

    // Agent #2 is now current and must not report outdated.
    clock += 1_000
    expect(await adapter.isCliBinaryOutdatedForIdleSweep(HOST_TEST_SESSION)).toBe(false)
  })

  it('captures the binary stamp before spawn so an upgrade racing between spawn and post-acquire is still detected', async () => {
    const root = await makeTempDir('orca-acp-adapter-race-')
    const binary = join(root, EXE_NAME)
    await writeFile(binary, fakeBinary('agy-v1.0.0'), { mode: 0o755 })

    const clock = HOST_TEST_NOW
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'acct-a',
      accounts: [{ id: 'acct-a', email: 'a@example.com' }]
    })
    cleanups.push(async () => {
      AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    })
    const outgrownReasons: string[] = []
    const baseSpec = acpLaunchSpecFor('antigravity')!
    const spec = {
      ...baseSpec,
      resumePreference: 'resume' as const,
      account: {
        ...baseSpec.account,
        prepare: async () => ({ key: 'acct-a', target: 'acct-a' })
      }
    }
    const agents: AcpScriptedAgent[] = []
    let host: StructuredAgentSessionHost | undefined
    let raceUpgrade: Promise<void> | null = null
    const configOptions = [
      {
        id: 'mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select' as const,
        currentValue: 'default',
        options: [{ value: 'default', name: 'Default' }]
      },
      {
        id: 'model',
        category: 'model',
        name: 'Model',
        type: 'select' as const,
        currentValue: 'gemini-4-neon',
        options: [{ value: 'gemini-4-neon', name: 'gemini-4-neon' }]
      }
    ]
    const launch = async (input?: {
      identity?: { providerHandle?: { nativeId: string } | null }
    }) => {
      const id = input?.identity?.providerHandle?.nativeId
      return {
        spec,
        command: binary,
        prefixArgs: [],
        args: [],
        cwd: root,
        env: {},
        envToDelete: [],
        fullAccess: false,
        resume: id
          ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] }
          : null
      }
    }
    const adapter = new AcpStructuredSessionAdapter({
      spec,
      resolveLaunch: launch,
      readLaunch: () => launch(),
      dataDirectory: root,
      readProcessStartTime: async () => {
        // Ensure the racing in-place replacement completes BEFORE startAcpStructuredSession finishes acquire.
        await raceUpgrade
        return 1
      },
      stopGraceMs: 1_000,
      now: () => clock,
      connect: (input, options) => {
        const next = new AcpScriptedAgent()
        const isFirst = agents.length === 0
        if (isFirst) {
          // Simulate binary replacement landing immediately after spawn(), before post-acquire capture.
          raceUpgrade = rename(binary, `${binary}.1700000100.old`).then(() =>
            writeFile(binary, fakeBinary('agy-v1.1.0-raced-upgrade-payload'), { mode: 0o755 })
          )
        }
        next.on('initialize', (req) =>
          next.reply(req, {
            protocolVersion: 1,
            agentInfo: { name: 'agy', version: isFirst ? '1.0.0' : '1.1.0' },
            agentCapabilities: { sessionCapabilities: { resume: {} } }
          })
        )
        next.on('session/new', (frame) =>
          next.reply(frame, { sessionId: 'agy-race-1', configOptions })
        )
        next.on('session/resume', (frame) => next.reply(frame, { configOptions }))
        next.on('session/set_config_option', (frame) => next.reply(frame, { configOptions }))
        next.on('session/prompt', (frame) => next.reply(frame, { stopReason: 'end_turn' }))
        agents.push(next)
        return new FakeAcpChild(input, options, next)
      },
      onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
      onEvent: (event) => host?.handleAdapterEvent(event)
    })
    const registry = new StructuredAgentRegistry([
      { definition: acpStructuredAgentDefinition(spec), adapter }
    ])
    const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
    const rig = await createQueuedMessageTestRig({
      attach: {
        provider: 'antigravity',
        agent: 'antigravity',
        providerHandle: undefined,
        accountHome: { variable: 'GEMINI_HOME', path: join(root, 'account') }
      },
      hostDeps: {
        agents: registry,
        adapter: router,
        now: () => clock,
        logger: {
          warn: (_message, meta) => {
            if (meta?.scope === 'outgrown-child' && typeof meta.reason === 'string') {
              outgrownReasons.push(meta.reason)
            }
          },
          error: vi.fn()
        }
      }
    })
    host = rig.host
    cleanups.push(async () => {
      await router.closeAll()
      await rig.dispose()
      agents.forEach((scripted) => scripted.close())
    })

    expect(await rig.send('first turn during race').result).toMatchObject({ ok: true })
    await vi.waitFor(async () => {
      // Pre-spawn stamp preserved the v1.0.0 baseline, so delivery immediately detects the raced
      // v1.1.0 upgrade, retires agent #1 via cli-upgrade, and dispatches the turn on agent #2.
      expect(agents).toHaveLength(2)
      expect(agents[0]!.frames.some((frame) => frame.method === 'session/prompt')).toBe(false)
      expect(agents[1]!.frames.some((frame) => frame.method === 'session/prompt')).toBe(true)
      expect(adapter.holdsDispatch(HOST_TEST_SESSION)).toBe(false)
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history.ok && !history.page.working).toBe(true)
    })
    expect(outgrownReasons).toEqual(['cli-upgrade'])
    expect(await adapter.isCliBinaryOutdatedForIdleSweep(HOST_TEST_SESSION)).toBe(false)
  })
})
