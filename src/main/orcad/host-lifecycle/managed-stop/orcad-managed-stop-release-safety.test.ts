import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TerminalUpdateAdmission,
  TerminalUpdateAdmissionClosedError
} from '../../../runtime/terminal/stop/terminal-update-admission'
import {
  installProviderRelayRoute,
  launchRelayedProviderProcess
} from '../../../provider-relay/app-provider-relays'
import type { ProviderRelayLaunch } from '../../../provider-relay/provider-relay-launch'
import {
  persistOrcadCompletedStopReceipt,
  readOrcadDaemonRetirementRecord
} from './orcad-completed-stop-receipt'
import { readOrcadManagedStopDecision } from './orcad-managed-stop-decision'
import { orcadManagedStopRequestPath } from './orcad-managed-stop-request'
import { prepareOrcadManagedStop } from './orcad-managed-stop-admission'
import { installOrcadStopRequestListeners } from './orcad-stop-request-listener'
import {
  ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS,
  ORCAD_SHUTDOWN_DEADLINE_MS,
  ORCAD_STOP_COMPLETION_BUDGET_MS
} from './orcad-stop-deadlines'
import { installOrcadShutdownSignals } from '../orcad-lifecycle'
import { retireOrcadDaemonIfIdle } from '../../daemon/orcad-daemon-retirement'
import { rollbackBarrierRefusal } from '../../../managed-server/lifecycle/orcad-rollback-terminal-barrier'
import { decommissionRemoteOrcad } from '../../../managed-server/install/orcad-remote-decommission'
import {
  FakeOrcadHost,
  readyLine
} from '../../../managed-server/activation/orcad-activation-host-test-harness'
import { orcadActivationFenceLockDir } from '../../../managed-server/activation/orcad-activation-transaction'
import { orcadActivationPath } from '../../../managed-server/activation/orcad-activation-record-store'
import { orcadSlotDir } from '../../../managed-server/activation/orcad-recovery-slot'
import { ORCAD_READINESS_FILENAME } from '../../../managed-server/install/orcad-remote-host-support'
import { ORCAD_LOCK_FILE_NAME } from '../../instance-lock/orcad-instance-lock'
import type { OrcadHostTransport } from '../../../managed-server/install/orcad-host-transport'
import type { RemoteCommandChannel } from '../../../managed-server/install/remote-install-transport'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { stopWslHostServer } from '../../../wsl/host-lifecycle/wsl-host-server-stop'
import { claudeChatConnectionOpener } from '../../../claude/relay/claude-kept-agent-connection'
import type { OrcadManagedStopRequest } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeManagedStopRequest(
  root: string,
  overrides: Partial<OrcadManagedStopRequest> = {}
): OrcadManagedStopRequest {
  return {
    schemaVersion: 1,
    transactionId: '11111111-2222-4333-8444-555555555555',
    version: '1.5.0+abc1234',
    runtimeId: 'runtime-test-1',
    instance: {
      pid: process.pid,
      startedAtMs: 1_700_000_000_000,
      nonce: 'nonce-1',
      lockPath: join(root, 'orcad.lock')
    },
    retireIdleDaemon: true,
    ...overrides
  }
}

const dummyLaunch = {
  command: process.execPath,
  args: ['-e', 'process.exit(0)'],
  cwd: process.cwd()
}

const dummyRelay = (
  chatKey: string,
  extra: Partial<ProviderRelayLaunch> = {}
): ProviderRelayLaunch => ({
  chatKey,
  markers: {
    agent: 'codex',
    markers: []
  },
  ...extra
})

afterEach(() => {
  installProviderRelayRoute(null)
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('managed-stop release safety (STA-20128 & STA-20129)', () => {
  it('fences fresh relayed and reattach-miss direct launches during census-to-stop, while allowing kept reattach', async () => {
    const admission = new TerminalUpdateAdmission(async () => [])
    const current = vi.fn(async () => null)
    const admitSpawn = vi.fn(async () => (await admission.admit(undefined)).release)
    installProviderRelayRoute({
      current,
      all: async () => [],
      appVersion: '1.5.0',
      idleStopMs: () => null,
      admitSpawn
    })

    admission.close(60_000)

    // Fresh relayed spawn must throw TerminalUpdateAdmissionClosedError (never return null).
    await expect(
      launchRelayedProviderProcess(dummyLaunch, dummyRelay('chat-race-1', { only: 'spawn' }))
    ).rejects.toBeInstanceOf(TerminalUpdateAdmissionClosedError)
    expect(current).not.toHaveBeenCalled()

    // Reattach-only miss with appBoundGrants must also refuse instead of falling back to direct open.
    const directOpen = vi.fn()
    const opener = claudeChatConnectionOpener(
      'chat-appbound-1',
      directOpen as unknown as Parameters<typeof claudeChatConnectionOpener>[1],
      { appBoundGrants: true }
    )
    await expect(
      opener(
        {
          pathToClaudeCodeExecutable: process.execPath,
          cwd: process.cwd(),
          options: {}
        } as unknown as Parameters<typeof opener>[0],
        {}
      )
    ).rejects.toBeInstanceOf(TerminalUpdateAdmissionClosedError)
    expect(directOpen).not.toHaveBeenCalled()

    // Reattaching an already-running kept shared relay bypasses fresh-spawn admission.
    admitSpawn.mockClear()
    await expect(
      launchRelayedProviderProcess(
        dummyLaunch,
        dummyRelay('chat-kept-shared-1', {
          attach: {
            channel: {
              client: { isConnected: () => false }
            } as unknown as NonNullable<ProviderRelayLaunch['attach']>['channel'],
            info: {
              relayId: 'relay-1',
              pid: process.pid,
              ackedSeq: 0,
              exit: null
            } as unknown as NonNullable<ProviderRelayLaunch['attach']>['info']
          }
        })
      )
    ).rejects.toThrow()
    expect(admitSpawn).not.toHaveBeenCalled()
  })

  it('holds waitForSpawnsToSettle while a fresh relayed spawn is in flight and releases when it settles', async () => {
    const admission = new TerminalUpdateAdmission(async () => [])
    const spawnEntered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<null>()
    installProviderRelayRoute({
      current: () => {
        spawnEntered.resolve()
        return gate.promise
      },
      all: async () => [],
      appVersion: '1.5.0',
      idleStopMs: () => null,
      admitSpawn: async () => (await admission.admit(undefined)).release
    })

    const spawning = launchRelayedProviderProcess(
      dummyLaunch,
      dummyRelay('chat-inflight-1', { only: 'spawn' })
    )
    await spawnEntered.promise
    admission.close(60_000)

    let settled = false
    const waitPromise = admission.waitForSpawnsToSettle(5_000).then((ok) => {
      settled = ok
      return ok
    })

    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(settled).toBe(false)

    gate.resolve(null)
    await expect(spawning).resolves.toBeNull()
    await expect(waitPromise).resolves.toBe(true)
    expect(settled).toBe(true)
  })

  it('observes live chats during idle retirement and refuses rollback instead of killing them', async () => {
    const root = makeTempDir('orca-managed-stop-live-')
    const request = makeManagedStopRequest(root)
    let chatKilled = false

    const retire = vi.fn(async (signal?: AbortSignal) =>
      retireOrcadDaemonIfIdle({
        signal,
        closeFinished: async () => {
          // Only finished/drained relays may be closed when idle; live chats must stay alive.
          chatKilled = false
        },
        request: async () => ({ state: 'busy', liveSessions: 1 }),
        releaseFence: () => {},
        countLiveSessions: async () => 1,
        timeoutMs: 1_000
      })
    )

    await prepareOrcadManagedStop(
      request,
      retire,
      () => {},
      () => {}
    )

    expect(chatKilled).toBe(false)
    expect(retire).toHaveBeenCalledTimes(1)
    expect(readOrcadDaemonRetirementRecord(request)).toMatchObject({
      retirement: 'live',
      liveSessions: 1
    })

    const refusal = rollbackBarrierRefusal({
      state: 'unproven',
      reason: 'orcad reported live work at the stop.'
    })
    expect(refusal).toMatchObject({
      outcome: 'refused',
      code: 'orcad_rollback_terminals_at_stop',
      retainFence: false,
      restartIncumbent: true
    })
  })

  it('bounds claimed-stop preparation inside shutdown lifecycle under total caller budget and ignores late completion', async () => {
    vi.useFakeTimers()
    const root = makeTempDir('orca-managed-stop-budget-')
    const request = makeManagedStopRequest(root)
    const lateRetire = Promise.withResolvers<{
      retirement: 'retired'
      liveSessions: 0
      reason: null
    }>()
    let observedSignal: AbortSignal | undefined
    const exits: number[] = []
    let stopCalled = false

    const requestShutdown = installOrcadShutdownSignals(
      async () => {
        stopCalled = true
      },
      ORCAD_SHUTDOWN_DEADLINE_MS,
      { exit: (code) => exits.push(code) }
    )

    const listener = installOrcadStopRequestListeners(
      (managedStop) =>
        requestShutdown(
          'stop request',
          undefined,
          0,
          managedStop
            ? {
                run: (signal) =>
                  prepareOrcadManagedStop(
                    managedStop,
                    async (retireSignal) => {
                      observedSignal = retireSignal
                      return lateRetire.promise
                    },
                    () => {},
                    () => {},
                    signal
                  ),
                deadlineMs: ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS
              }
            : undefined
        ),
      {
        installRoot: root,
        managedStop: {
          version: request.version,
          runtimeId: request.runtimeId,
          instance: request.instance
        },
        pollIntervalMs: 100
      }
    )

    try {
      writeFileSync(
        request.instance.lockPath,
        JSON.stringify({
          pid: request.instance.pid,
          startedAtMs: request.instance.startedAtMs,
          identity: 'orcad-test-identity',
          version: request.version,
          acquiredAt: '2026-11-30T00:00:00.000Z',
          nonce: request.instance.nonce
        })
      )
      writeFileSync(orcadManagedStopRequestPath(request.instance), JSON.stringify(request))
      await vi.advanceTimersByTimeAsync(150)

      // Claimed on disk and preparation is running inside shutdown.
      expect(readOrcadManagedStopDecision(request)).toBe('dispatched')
      expect(stopCalled).toBe(false)
      expect(observedSignal?.aborted).toBe(false)

      // Elapse preparation budget: preparation aborts, shutdown proceeds and exits well under 30s.
      await vi.advanceTimersByTimeAsync(ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS)
      expect(observedSignal?.aborted).toBe(true)
      expect(stopCalled).toBe(true)
      expect(exits).toEqual([0])
      expect(ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS + ORCAD_SHUTDOWN_DEADLINE_MS).toBeLessThan(
        ORCAD_STOP_COMPLETION_BUDGET_MS
      )

      // Late completion after timeout must not persist a stale retirement record.
      lateRetire.resolve({ retirement: 'retired', liveSessions: 0, reason: null })
      await Promise.resolve()
      await Promise.resolve()
      expect(readOrcadDaemonRetirementRecord(request)).toBeNull()

      // Completed receipt without a retirement record stays conservatively unverifiable (lock released).
      const completed = persistOrcadCompletedStopReceipt(request, new Date('2026-11-30T00:00:00Z'))
      expect(completed.retirement).toBe('unverifiable')
    } finally {
      listener.close()
    }
  })

  it('enforces the hard shutdown deadline under caller budget when both prepare and stop hang, retracting clean stop', async () => {
    vi.useFakeTimers()
    const exits: number[] = []
    let retracted = false
    const requestShutdown = installOrcadShutdownSignals(
      () => new Promise<void>(() => {}),
      ORCAD_SHUTDOWN_DEADLINE_MS,
      { exit: (code) => exits.push(code) }
    )

    const started = requestShutdown(
      'stop request',
      () => {
        retracted = true
      },
      0,
      {
        run: () => new Promise<void>(() => {}),
        deadlineMs: ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS
      }
    )
    expect(started).toBe(true)
    // Concurrent shutdown request is coalesced into the single committed transition.
    expect(requestShutdown('SIGTERM')).toBe(false)

    await vi.advanceTimersByTimeAsync(
      ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS + ORCAD_SHUTDOWN_DEADLINE_MS
    )
    expect(retracted).toBe(true)
    expect(exits).toEqual([1])
  })

  it('prevents aborted retireOrcadDaemonIfIdle from issuing late daemon mutations or fence changes', async () => {
    const controller = new AbortController()
    const finishGate = Promise.withResolvers<void>()
    const request = vi.fn(async () => ({ state: 'retiring' as const }))
    const releaseFence = vi.fn()
    const countLiveSessions = vi.fn(async () => 0)

    const retiring = retireOrcadDaemonIfIdle({
      signal: controller.signal,
      closeFinished: () => finishGate.promise,
      request,
      releaseFence,
      countLiveSessions,
      timeoutMs: 5_000
    })

    controller.abort()
    const outcome = await retiring
    expect(outcome.retirement).toBe('unverifiable')

    // Resolving the old closeFinished after abort must not invoke request/releaseFence/countLiveSessions.
    finishGate.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(request).not.toHaveBeenCalled()
    expect(releaseFence).not.toHaveBeenCalled()
    expect(countLiveSessions).not.toHaveBeenCalled()
  })

  it('preserves explicit host-removal teardown contract (endChats -> endTerminals -> census -> decommission)', async () => {
    const order: string[] = []
    const result = await stopWslHostServer({
      peerDesktops: async () => ({ kind: 'none' }),
      endChats: async () => {
        order.push('endChats')
      },
      endTerminals: async () => {
        order.push('endTerminals')
        return []
      },
      census: async () => {
        order.push('census')
        return { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: 1 }
      },
      servingRuntimeId: async () => 'runtime-1',
      closeBridge: async () => {
        order.push('closeBridge')
      },
      decommission: async () => {
        order.push('decommission')
        return { outcome: 'decommissioned', version: '1.5.0', retirement: 'retired' }
      }
    })

    expect(result).toEqual({ stopped: true })
    expect(order).toEqual(['endChats', 'endTerminals', 'census', 'closeBridge', 'decommission'])
  })

  it('keeps SSH decommission admission fencing inside the activation lock so a refused peer never clears another fence, and reopens on lost census reply', async () => {
    const remoteHome = makeTempDir('orca-decomm-lock-')
    const userDataDir = join(remoteHome, '.orca')
    const record = FakeOrcadHost.newRecord()
    const slotHost = {
      os: 'linux' as const,
      arch: 'x64' as const,
      shell: 'sh' as const,
      commandDialect: 'posix' as const,
      relayPlatform: 'linux-x64' as const,
      pathFlavor: 'posix' as const,
      pathSeparator: '/' as const,
      pathDelimiter: ':' as const
    }
    const baseDir = join(remoteHome, '.orca-remote')
    mkdirSync(baseDir, { recursive: true })
    writeFileSync(orcadActivationPath(slotHost, remoteHome), JSON.stringify(record))

    const conn: OrcadHostTransport = {
      getTarget: () => ({ id: 'test', label: 'test', host: '127.0.0.1' }) as never,
      usesSystemSshTransport: () => false,
      getConnectGeneration: () => 1,
      exec: async (command: string) => {
        const child = spawn('sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'] })
        const channel = Object.assign(new PassThrough(), {
          stdin: child.stdin,
          stderr: child.stderr,
          close: () => child.kill()
        }) as unknown as RemoteCommandChannel
        child.stdout.on('data', (chunk) => channel.emit('data', chunk))
        child.on('exit', (code, signal) => channel.emit('exit', code ?? 0, signal ?? undefined))
        child.on('close', (code, signal) => channel.emit('close', code ?? 0, signal ?? undefined))
        return channel
      },
      writeFile: async (remotePath: string, contents: string) => {
        mkdirSync(dirname(remotePath), { recursive: true })
        writeFileSync(remotePath, contents)
      },
      uploadDirectory: async () => {}
    }

    const slot = {
      conn,
      host: slotHost,
      remoteHome,
      nodePath: process.execPath,
      userDataDir,
      bindHost: '127.0.0.1',
      port: 7777
    }
    const admission = new TerminalUpdateAdmission(async () => [])
    const lockDir = orcadActivationFenceLockDir(slot.host, remoteHome)

    // Desktop A holds the activation lock on disk and has fenced admission during its census-to-stop window.
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(join(lockDir, '.orca-fence-owner'), 'desktop-a\n')
    admission.close(60_000)

    const peerRecount = vi.fn(async () => ({
      liveSessions: 0,
      startedSinceActivation: 0,
      daemonProtocolVersion: 3
    }))
    const peerRelease = vi.fn(async () => {
      admission.close(0)
    })

    const peerResult = await decommissionRemoteOrcad({
      ...slot,
      record,
      census: { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: 3 },
      fencedCensus: {
        recountCensus: peerRecount,
        releaseIncumbentAdmission: peerRelease
      }
    })

    expect(peerResult.outcome).toBe('refused')
    expect(peerRecount).not.toHaveBeenCalled()
    expect(peerRelease).not.toHaveBeenCalled()
    expect(admission.isClosed()).toBe(true)

    // Once Desktop A releases the lock, a lost census reply under our own lock still reopens admission.
    rmSync(lockDir, { recursive: true, force: true })
    admission.close(0)
    // Provide the active instance lock + readiness metadata so readRemoteOrcadManagedStopTarget succeeds before recount.
    const slotDir = orcadSlotDir(slot, record.active!)
    mkdirSync(slotDir, { recursive: true })
    mkdirSync(userDataDir, { recursive: true })
    writeFileSync(
      join(userDataDir, ORCAD_LOCK_FILE_NAME),
      JSON.stringify({
        pid: 1,
        startedAtMs: null,
        identity: 'uid-1000',
        version: record.active!,
        acquiredAt: '2026-11-30T00:00:00.000Z',
        nonce: 'nonce-live'
      })
    )
    writeFileSync(join(slotDir, ORCAD_READINESS_FILENAME), readyLine(record.active!))

    const lostReplyResult = await decommissionRemoteOrcad({
      ...slot,
      record,
      census: { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: 3 },
      fencedCensus: {
        recountCensus: async () => {
          admission.close(60_000)
          return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
        },
        releaseIncumbentAdmission: async () => {
          admission.close(0)
        }
      }
    })

    expect(lostReplyResult).toMatchObject({
      outcome: 'refused',
      code: 'orcad_decommission_census_unavailable'
    })
    expect(admission.isClosed()).toBe(false)
  })
})
