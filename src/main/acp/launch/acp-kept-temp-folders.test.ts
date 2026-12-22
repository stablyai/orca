import { EventEmitter } from 'node:events'
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as durableFiles from '../../filesystem/durable-file-write'
import { createClaudeChildTreeReaper } from '../../claude/child-process/claude-agent-sdk-exit-proof'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'
import { ProviderRelayHost } from '../../daemon/provider-relay/provider-relay-host'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type {
  ProviderProcessCloseResult,
  ProviderProcessTree
} from '../../provider-process/provider-process-close'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import { isAgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  ACP_KEPT_TEMP_OWNER_FILE,
  acpKeptTempRoot,
  acpSharedRelayChatKeyForAttempt,
  allocateAcpKeptTempFolder,
  parseAcpKeptTempOwner,
  reserveAcpKeptTempFolder,
  type AcpKeptTempOwner
} from './acp-kept-temp-folders'
import { sweepAcpKeptTempRoot as sweepBatches } from './acp-kept-temp-sweep'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map(async (dir) => {
      await rm(dir, { recursive: true, force: true })
    })
  )
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

function fakeDaemonClient(
  instance: string,
  pid = 1001,
  startedAtMs = 10_000,
  request: (type: string, payload?: unknown) => Promise<unknown> = async () => ({
    daemonInstance: instance,
    relays: []
  })
): DaemonClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep reads only getDaemonIdentity().
  return {
    getDaemonIdentity: () => ({ launchNonce: instance, pid, startedAtMs, providerRelay: true }),
    request
  } as unknown as DaemonClient
}

async function sweepAcpKeptTempRoot(...args: Parameters<typeof sweepBatches>) {
  const result = { scanned: 0, removed: 0, preserved: 0 }
  for await (const batch of sweepBatches(...args)) {
    result.scanned += batch.scanned
    result.removed += batch.removed
    result.preserved += batch.preserved
  }
  return result
}

function relayInfo(overrides: Partial<ProviderRelayInfo> = {}): ProviderRelayInfo {
  return {
    relayId: 'r-1',
    chatKey: 'acp-shared:antigravity:attempt-1',
    agent: 'acp-shared:antigravity',
    pid: 2002,
    spawnedAtMs: 12_000,
    attached: false,
    nextSeq: 1,
    ackedSeq: 0,
    pendingCount: 0,
    exit: null,
    ...overrides
  }
}

describe('acp-kept-temp-folders', () => {
  it('does not reserve a folder when the selected daemon cannot fence a spawn', async () => {
    const dataDirectory = await makeTempDir('orca-kept-temp-legacy-')
    await expect(
      reserveAcpKeptTempFolder(fakeDaemonClient('legacy'), {
        dataDirectory,
        agent: 'antigravity'
      })
    ).resolves.toBeNull()
    expect(await exists(await acpKeptTempRoot(dataDirectory, 'antigravity'))).toBe(false)
  })
  it('uses a downgrade-safe root separate from acp-temp and isolates attempts so old exits cannot delete newer folders', async () => {
    const dataDir = await makeTempDir('orca-kept-temp-root-')
    const keptRoot = await acpKeptTempRoot(dataDir, 'antigravity')
    tempDirs.push(keptRoot)
    expect(keptRoot).not.toContain('acp-temp')

    const daemon = { instance: 'd-1', pid: 1001, startedAtMs: 10_000 }
    const first = await allocateAcpKeptTempFolder({
      dataDirectory: dataDir,
      agent: 'antigravity',
      daemon,
      accountKey: 'acct-a'
    })
    const second = await allocateAcpKeptTempFolder({
      dataDirectory: dataDir,
      agent: 'antigravity',
      daemon,
      accountKey: 'acct-a'
    })
    expect(first.path).not.toBe(second.path)

    const ownerRaw = await readFile(join(first.path, ACP_KEPT_TEMP_OWNER_FILE), 'utf8')
    const owner = parseAcpKeptTempOwner(ownerRaw)
    expect(owner).toMatchObject({
      version: 1,
      attemptId: first.attemptId,
      agent: 'antigravity',
      daemon,
      accountKey: 'acct-a'
    })

    // First attempt exits cleanly -> removes only its own folder; second remains intact.
    await first.removeIfProvenExited(true)
    expect(await exists(first.path)).toBe(false)
    expect(await exists(second.path)).toBe(true)

    // Unproven exit (e.g. lost daemon outcome) preserves the folder on disk.
    await second.removeIfProvenExited(false)
    expect(await exists(second.path)).toBe(true)
  })

  it('fails pre-spawn and cleans up the empty folder if owner metadata cannot be written', async () => {
    const dataDir = await makeTempDir('orca-kept-temp-ro-')
    const keptRoot = await acpKeptTempRoot(dataDir, 'antigravity')
    await mkdir(keptRoot, { recursive: true, mode: 0o700 })
    // A parent chmod can fail at mkdir on POSIX and still allow the write on Windows.
    await mkdir(join(keptRoot, 'other-session'))
    const failure = Object.assign(new Error('owner write denied'), { code: 'EACCES' })
    const writer = vi.spyOn(durableFiles, 'writeFileDurable').mockRejectedValueOnce(failure)

    let caught: unknown
    try {
      await allocateAcpKeptTempFolder({
        dataDirectory: dataDir,
        agent: 'antigravity',
        daemon: { instance: 'd-1', pid: 1001, startedAtMs: 10_000 },
        attemptId: 'ro-attempt'
      })
    } catch (error) {
      caught = error
    } finally {
      writer.mockRestore()
    }

    expect(isAgentSessionPreSpawnError(caught)).toBe(true)
    expect(caught).toMatchObject({ reason: 'launchPreparationFailed', cause: failure })
    expect(await readdir(keptRoot)).toEqual(['other-session'])
  })

  it('preserves unowned, corrupt, and unknown-owner folders while reclaiming only positively proven dead folders', async () => {
    const root = await makeTempDir('orca-kept-temp-sweep-')
    const now = 500_000

    // 1. Folder with no owner file (Finding #4) -> MUST be preserved.
    const noOwner = join(root, 'run-0123456789abcdef')
    await mkdir(noOwner, { recursive: true })

    // 2. Folder with corrupt JSON owner -> MUST be preserved.
    const corrupt = join(root, 'run-corrupt')
    await mkdir(corrupt, { recursive: true })
    await writeFile(join(corrupt, ACP_KEPT_TEMP_OWNER_FILE), '{not-json')

    // 3. Live relay on answering daemon -> MUST be preserved.
    const liveDir = join(root, 'run-live')
    await mkdir(liveDir, { recursive: true })
    const liveOwner: AcpKeptTempOwner = {
      version: 1,
      attemptId: 'live',
      agent: 'antigravity',
      createdAtMs: now - 10_000,
      daemon: { instance: 'd-live', pid: 1001, startedAtMs: 1_000 },
      relayId: 'r-live'
    }
    await writeFile(join(liveDir, ACP_KEPT_TEMP_OWNER_FILE), JSON.stringify(liveOwner))

    // 4. Gone relay on answering daemon -> MUST be removed.
    const goneDir = join(root, 'run-gone')
    await mkdir(goneDir, { recursive: true })
    const goneOwner: AcpKeptTempOwner = {
      version: 1,
      attemptId: 'gone',
      agent: 'antigravity',
      createdAtMs: now - 10_000,
      daemon: { instance: 'd-live', pid: 1001, startedAtMs: 1_000 },
      spawnDeadlineAtMs: now - 1,
      relayId: 'r-gone'
    }
    await writeFile(join(goneDir, ACP_KEPT_TEMP_OWNER_FILE), JSON.stringify(goneOwner))

    // 5. Unreachable daemon whose listing times out -> MUST be preserved.
    const timeoutDir = join(root, 'run-timeout')
    await mkdir(timeoutDir, { recursive: true })
    const timeoutOwner: AcpKeptTempOwner = {
      version: 1,
      attemptId: 'timeout',
      agent: 'antigravity',
      createdAtMs: now - 300_000,
      daemon: { instance: 'd-timeout', pid: 1002, startedAtMs: 2_000 },
      relayId: 'r-timeout'
    }
    await writeFile(join(timeoutDir, ACP_KEPT_TEMP_OWNER_FILE), JSON.stringify(timeoutOwner))

    // A root PID with no answering daemon cannot prove its descendants are gone.
    const deadBothDir = join(root, 'run-dead-both')
    await mkdir(deadBothDir, { recursive: true })
    const deadBothOwner: AcpKeptTempOwner = {
      version: 1,
      attemptId: 'dead-both',
      agent: 'antigravity',
      createdAtMs: now - 10_000,
      daemon: { instance: 'd-dead', pid: 1003, startedAtMs: 3_000 },
      relayId: 'r-dead-both',
      agentProcess: { pid: 2003, startedAtMs: 3_500 }
    }
    await writeFile(join(deadBothDir, ACP_KEPT_TEMP_OWNER_FILE), JSON.stringify(deadBothOwner))

    // 7. Dead daemon + still-live agent process -> MUST be preserved.
    const deadDaemonLiveAgentDir = join(root, 'run-live-agent')
    await mkdir(deadDaemonLiveAgentDir, { recursive: true })
    const deadDaemonLiveAgentOwner: AcpKeptTempOwner = {
      version: 1,
      attemptId: 'live-agent',
      agent: 'antigravity',
      createdAtMs: now - 300_000,
      daemon: { instance: 'd-dead', pid: 1003, startedAtMs: 3_000 },
      relayId: 'r-live-agent',
      agentProcess: { pid: 2004, startedAtMs: 3_600 }
    }
    await writeFile(
      join(deadDaemonLiveAgentDir, ACP_KEPT_TEMP_OWNER_FILE),
      JSON.stringify(deadDaemonLiveAgentOwner)
    )

    // An old reservation without a daemon-enforced deadline stays unknown.
    const freshReserveDir = join(root, 'run-reserve-fresh')
    await mkdir(freshReserveDir, { recursive: true })
    await writeFile(
      join(freshReserveDir, ACP_KEPT_TEMP_OWNER_FILE),
      JSON.stringify({
        version: 1,
        attemptId: 'reserve-fresh',
        agent: 'antigravity',
        createdAtMs: now - 5_000,
        daemon: { instance: 'd-live', pid: 1001, startedAtMs: 1_000 }
      } satisfies AcpKeptTempOwner)
    )

    const staleReserveDir = join(root, 'run-reserve-stale')
    await mkdir(staleReserveDir, { recursive: true })
    await writeFile(
      join(staleReserveDir, ACP_KEPT_TEMP_OWNER_FILE),
      JSON.stringify({
        version: 1,
        attemptId: 'reserve-stale',
        agent: 'antigravity',
        createdAtMs: now - 180_000,
        daemon: { instance: 'd-live', pid: 1001, startedAtMs: 1_000 }
      } satisfies AcpKeptTempOwner)
    )

    const result = await sweepAcpKeptTempRoot(root, {
      listClients: async () => [
        fakeDaemonClient('d-live', 1001, 1_000),
        fakeDaemonClient('d-timeout', 1002, 2_000)
      ],
      listInstance: async (client) => {
        const instance = client.getDaemonIdentity()?.launchNonce
        if (instance === 'd-live') {
          return {
            daemonInstance: instance,
            spawnFencedThroughMs: now,
            relays: [
              relayInfo({
                relayId: 'r-live',
                chatKey: acpSharedRelayChatKeyForAttempt('antigravity', 'live')
              })
            ]
          }
        }
        return null
      }
    })

    expect(result).toEqual({ scanned: 9, removed: 1, preserved: 8 })
    expect(await exists(noOwner)).toBe(true)
    expect(await exists(corrupt)).toBe(true)
    expect(await exists(liveDir)).toBe(true)
    expect(await exists(goneDir)).toBe(false)
    expect(await exists(timeoutDir)).toBe(true)
    expect(await exists(deadBothDir)).toBe(true)
    expect(await exists(deadDaemonLiveAgentDir)).toBe(true)
    expect(await exists(freshReserveDir)).toBe(true)
    expect(await exists(staleReserveDir)).toBe(true)
  })

  it('clears a reservation after its daemon-enforced deadline and an exact inventory answer', async () => {
    const dataDirectory = await makeTempDir('orca-kept-temp-deadline-')
    const request = vi.fn(async () => ({
      daemonInstance: 'deadline-owner',
      spawnFencedThroughMs: 2_000,
      relays: []
    }))
    const client = fakeDaemonClient('deadline-owner', 1001, 1_000, request)
    const reservation = await reserveAcpKeptTempFolder(client, {
      dataDirectory,
      agent: 'antigravity'
    })
    expect(request).toHaveBeenCalledWith(
      'relayList',
      { spawnFenceProof: true, relayIds: [] },
      1_000
    )
    expect(reservation?.spawnFence).toEqual({ instance: 'deadline-owner', deadlineAtMs: 32_000 })
    expect(reservation?.folder.currentOwner().spawnDeadlineAtMs).toBe(32_000)
    const replacement = providerRelayChannel(fakeDaemonClient('replacement', 1002, 2_000, request))
    await expect(
      replacement.spawn(
        {
          command: '/usr/bin/agy',
          ownerExecutable: '/usr/bin/orca-provider-exec',
          args: ['acp'],
          cwd: reservation!.folder.path,
          env: {},
          spawnFence: reservation!.spawnFence
        },
        reservation!.chatKey,
        { idleStopMs: null, markers: [] },
        'antigravity'
      )
    ).resolves.toEqual({ refused: 'unavailable' })
    expect(request).toHaveBeenCalledTimes(1)
    const root = await acpKeptTempRoot(dataDirectory, 'antigravity')
    tempDirs.push(root)
    await reservation!.folder.removeIfProvenExited(false)
    const sweep = (through: number) =>
      sweepAcpKeptTempRoot(root, {
        listClients: async () => [client],
        listInstance: async () => ({
          daemonInstance: 'deadline-owner',
          spawnFencedThroughMs: through,
          relays: []
        })
      })
    await expect(sweep(31_999)).resolves.toEqual({ scanned: 1, removed: 0, preserved: 1 })
    await expect(sweep(32_000)).resolves.toEqual({ scanned: 1, removed: 1, preserved: 0 })
    expect(await exists(reservation!.folder.path)).toBe(false)
  })

  it('holds an orphan with an unproven tree after a lost close reply until its own start confirms absence', async () => {
    const dataDirectory = await makeTempDir('orca-kept-temp-lost-close-')
    const close = vi.fn(async () => {
      throw new Error('lost close reply')
    })
    const daemon = fakeDaemonClient('deadline-owner', 1001, 1_000, close)
    const root = await acpKeptTempRoot(dataDirectory, 'antigravity')
    const folder = await allocateAcpKeptTempFolder({
      dataDirectory,
      agent: 'antigravity',
      attemptId: 'lost-close',
      spawnDeadlineAtMs: 2,
      daemon: { instance: 'deadline-owner', pid: 1001, startedAtMs: 1_000 }
    })
    tempDirs.push(root)
    await folder.removeIfProvenExited(false)
    const orphan = relayInfo({
      chatKey: acpSharedRelayChatKeyForAttempt('antigravity', folder.attemptId),
      exit: { code: 0, signal: null },
      treeCloseUnproven: true
    })
    const listClients = async () => [daemon]
    await expect(
      sweepAcpKeptTempRoot(root, {
        listClients,
        listInstance: async () => ({
          daemonInstance: 'deadline-owner',
          spawnFencedThroughMs: 2,
          relays: [relayInfo({ chatKey: orphan.chatKey })]
        })
      })
    ).resolves.toMatchObject({ removed: 0, preserved: 1 })
    expect(close).not.toHaveBeenCalled()
    await expect(
      sweepAcpKeptTempRoot(root, {
        listClients,
        listInstance: async () => ({
          daemonInstance: 'deadline-owner',
          spawnFencedThroughMs: 2,
          relays: [orphan]
        })
      })
    ).resolves.toMatchObject({ removed: 0, preserved: 1 })
    expect(close).toHaveBeenCalledTimes(1)
    expect(await exists(folder.path)).toBe(true)
    for (const daemonInstance of ['other-start', 'deadline-owner']) {
      await expect(
        sweepAcpKeptTempRoot(root, {
          listClients,
          listInstance: async () => ({
            daemonInstance,
            spawnFencedThroughMs: 2,
            relays: []
          })
        })
      ).resolves.toMatchObject({ removed: Number(daemonInstance === 'deadline-owner') })
    }
    expect(await exists(folder.path)).toBe(false)
  })

  it('bounds daemon listing RPCs to O(D) across 100 and 1,000 leftover folders', async () => {
    for (const totalFolders of [100, 1_000]) {
      const root = await makeTempDir(`orca-kept-temp-scale-${totalFolders}-`)
      const daemonInstances = ['d-a', 'd-b', 'd-c']
      for (let index = 0; index < totalFolders; index++) {
        const folder = join(root, `run-scale-${index}`)
        await mkdir(folder, { recursive: true })
        const owner: AcpKeptTempOwner = {
          version: 1,
          attemptId: `scale-${index}`,
          agent: 'antigravity',
          createdAtMs: 1_000,
          daemon: {
            instance: daemonInstances[index % daemonInstances.length]!,
            pid: 5000 + (index % daemonInstances.length),
            startedAtMs: 1_000
          },
          relayId: `r-${index}`,
          spawnDeadlineAtMs: 2_000
        }
        await writeFile(join(folder, ACP_KEPT_TEMP_OWNER_FILE), JSON.stringify(owner))
      }

      const listInstance = vi.fn(async (client: DaemonClient) => ({
        daemonInstance: client.getDaemonIdentity()?.launchNonce,
        spawnFencedThroughMs: 2_000,
        relays: []
      }))
      const listClients = async () =>
        daemonInstances.map((instance, i) => fakeDaemonClient(instance, 5000 + i, 1_000))
      const unanswered = vi.fn(async () => null)
      await expect(
        sweepAcpKeptTempRoot(root, { listClients, listInstance: unanswered })
      ).resolves.toEqual({
        scanned: totalFolders,
        removed: 0,
        preserved: totalFolders
      })
      expect(unanswered).toHaveBeenCalledTimes(daemonInstances.length)
      const result = await sweepAcpKeptTempRoot(root, {
        listClients,
        listInstance
      })

      expect(result.scanned).toBe(totalFolders)
      expect(result.removed).toBe(totalFolders)
      // Strictly O(D): at most 1 listing RPC per daemon instance, regardless of 100 vs 1,000 folders.
      expect(listInstance).toHaveBeenCalledTimes(daemonInstances.length)
    }
  })

  it('settles a fenced child that exits on its own before its first close across close, retention, sweep, and daemon idle', async () => {
    const dataDirectory = await makeTempDir('orca-kept-temp-natural-exit-')
    const runtimeDir = await makeTempDir('orca-kept-temp-natural-runtime-')
    const processes: { finishNaturally: () => void }[] = []
    const host = new ProviderRelayHost({
      runtimeDir,
      appVersion: '1.0.0',
      entryPath: null,
      daemonInstance: 'natural-exit-start',
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: runtimeDir,
        spawn: () => {
          const child = Object.assign(new EventEmitter(), {
            pid: 51_510 + processes.length,
            stdin: new PassThrough(),
            stdout: new PassThrough(),
            stderr: new PassThrough(),
            kill: () => true,
            ready: Promise.resolve()
          })
          type ExitEvent = {
            code: number | null
            signal: NodeJS.Signals | null
            processless: boolean
          }
          const listeners: ((exit: ExitEvent) => void)[] = []
          let exited = false
          let resolveExit = (): void => {}
          const exitPromise = new Promise<void>((resolve) => {
            resolveExit = resolve
          })
          const finishNaturally = (): void => {
            if (exited) {
              return
            }
            exited = true
            child.stdout.end()
            for (const listener of listeners) {
              listener({ code: 0, signal: null, processless: false })
            }
            resolveExit()
          }
          processes.push({ finishNaturally })
          const managed = {
            child,
            supervised: false,
            processless: false,
            get rootVerdict() {
              return exited ? 'exited' : 'live'
            },
            get rootExitObserved() {
              return exited
            },
            lastCloseResult: null,
            get exitStatus() {
              return exited ? { code: 0, signal: null, processless: false } : null
            },
            exitPromise,
            executableMissing: false,
            spawnAbsence: null,
            stderrTail: () => '',
            onExit: (listener: (exit: ExitEvent) => void) => {
              listeners.push(listener)
            },
            terminateTree: async () => ({ root: 'exited', tree: 'exited' }),
            close: async (tree?: ProviderProcessTree): Promise<ProviderProcessCloseResult> => {
              await tree?.capture()
              const verdict = tree ? await tree.reap() : 'exited'
              finishNaturally()
              return { root: 'exited', tree: verdict }
            },
            closeWriter: async (): Promise<ProviderProcessCloseResult> => ({
              root: 'exited',
              tree: 'exited'
            })
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay reads only these ManagedProviderProcess members.
          return managed as unknown as ManagedProviderProcess
        },
        reaper: (child, deps) => createClaudeChildTreeReaper(child, { ...deps, platform: 'linux' })
      })
    })
    const client = fakeDaemonClient('natural-exit-start', 1001, 1_000, async (type, payload) => {
      if (type !== 'relayList') {
        throw new Error(`Unexpected daemon request: ${type}`)
      }
      const record = typeof payload === 'object' && payload !== null ? payload : {}
      const relayIds =
        'relayIds' in record && Array.isArray(record.relayIds)
          ? record.relayIds.filter((id): id is string => typeof id === 'string')
          : undefined
      const spawnFenceProof = 'spawnFenceProof' in record && record.spawnFenceProof === true
      return {
        daemonInstance: 'natural-exit-start',
        ...host.list(relayIds, undefined, spawnFenceProof)
      }
    })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const reservation = await reserveAcpKeptTempFolder(client, {
        dataDirectory,
        agent: 'antigravity'
      })
      expect(reservation).not.toBeNull()
      const root = await acpKeptTempRoot(dataDirectory, 'antigravity')
      tempDirs.push(root)
      const firstSpawn = await host.spawn(
        {
          command: '/usr/bin/agy',
          args: ['acp'],
          cwd: reservation!.folder.path,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec',
          spawnFence: reservation!.spawnFence
        },
        reservation!.chatKey,
        undefined,
        'antigravity'
      )
      expect('relayId' in firstSpawn).toBe(true)
      if (!('relayId' in firstSpawn)) {
        return
      }
      await reservation!.folder.removeIfProvenExited(false)
      // Child exits naturally before its first close(), so the reaper never captured while live.
      processes[0]!.finishNaturally()
      await new Promise((resolve) => setImmediate(resolve))
      const listed = host.list().relays
      expect(listed).toHaveLength(1)
      expect(listed[0]?.exit).toEqual({ code: 0, signal: null })
      expect(listed[0]?.treeCloseUnproven).toBeUndefined()

      clock.mockReturnValue(reservation!.spawnFence.deadlineAtMs)
      await expect(
        sweepAcpKeptTempRoot(root, {
          listClients: async () => [client],
          listInstance: async () => ({
            daemonInstance: 'natural-exit-start',
            ...host.list(undefined, undefined, true)
          })
        })
      ).resolves.toEqual({ scanned: 1, removed: 1, preserved: 0 })
      expect(await exists(reservation!.folder.path)).toBe(false)

      await expect(host.close(firstSpawn.relayId, undefined)).resolves.toBe(true)
      expect(host.list().relays).toEqual([])
      expect(host.idle()).toBe(true)

      // A second naturally-exiting fenced relay without host.close() clears on retention expiry.
      const secondSpawn = await host.spawn(
        {
          command: '/usr/bin/agy',
          args: ['acp'],
          cwd: runtimeDir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec',
          spawnFence: {
            instance: 'natural-exit-start',
            deadlineAtMs: reservation!.spawnFence.deadlineAtMs + 60_000
          }
        },
        'acp-shared:antigravity:natural-retention',
        undefined,
        'antigravity'
      )
      expect('relayId' in secondSpawn).toBe(true)
      processes[1]!.finishNaturally()
      await new Promise((resolve) => setImmediate(resolve))
      expect(host.idle()).toBe(false)
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      expect(host.list().relays).toEqual([])
      expect(host.idle()).toBe(true)
    } finally {
      vi.useRealTimers()
      clock.mockRestore()
      await host.dispose()
    }
  })

  it('re-probes absent relayId owners before removing when the cached sweep listing predates their spawn deadline', async () => {
    const root = await makeTempDir('orca-kept-temp-late-relay-')
    const lateDir = join(root, 'run-late-live')
    await mkdir(lateDir, { recursive: true })
    const lateOwner: AcpKeptTempOwner = {
      version: 1,
      attemptId: 'late-live',
      agent: 'antigravity',
      createdAtMs: 9_000,
      spawnDeadlineAtMs: 40_000,
      daemon: { instance: 'd-late', pid: 4001, startedAtMs: 1_000 },
      relayId: 'r-late-live'
    }
    await writeFile(join(lateDir, ACP_KEPT_TEMP_OWNER_FILE), JSON.stringify(lateOwner))
    const request = vi.fn(async (_type: string, payload?: unknown) => {
      const relayIds =
        payload &&
        typeof payload === 'object' &&
        'relayIds' in payload &&
        Array.isArray(payload.relayIds)
          ? payload.relayIds
          : undefined
      return {
        daemonInstance: 'd-late',
        spawnFencedThroughMs: 10_000,
        // Simulate a live relay spawned after the initial full sweep listing snapshot was taken.
        relays: relayIds?.includes('r-late-live')
          ? [
              relayInfo({
                relayId: 'r-late-live',
                chatKey: acpSharedRelayChatKeyForAttempt('antigravity', 'late-live')
              })
            ]
          : []
      }
    })
    const client = fakeDaemonClient('d-late', 4001, 1_000, request)
    await expect(
      sweepAcpKeptTempRoot(root, { listClients: async () => [client] })
    ).resolves.toEqual({ scanned: 1, removed: 0, preserved: 1 })
    expect(await exists(lateDir)).toBe(true)
    expect(request).toHaveBeenCalledWith(
      'relayList',
      { spawnFenceProof: true, relayIds: ['r-late-live'] },
      3_000
    )
  })
})
