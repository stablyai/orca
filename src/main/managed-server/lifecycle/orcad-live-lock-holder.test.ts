import { execFileSync, spawnSync } from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { OrcadHostTarget, OrcadHostTransport } from '../install/orcad-host-transport'
import type * as RemoteContext from '../install/orcad-remote-context'
import type * as RuntimeControl from '../install/orcad-remote-runtime-control'
import type * as RecordFile from '../install/orcad-remote-record-file'
import type * as ActivationRecovery from '../activation/orcad-activation-recovery'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  evaluateLiveOrcadLockHolder,
  parsePosixPidAndHostIdentityProbe,
  parseRuntimeMetadataEndpoint,
  posixPidAndHostIdentityProbeCommand,
  probeLiveOrcadLockHolder
} from './orcad-live-lock-holder'
import {
  readManagedOrcadPublishedPort,
  resolveManagedOrcadTunnelPort
} from './orcad-managed-bound-port'
import { wakeStoppedManagedOrcad } from './orcad-managed-wake'
import type { OrcadSlotOptions } from '../activation/orcad-recovery-slot'

const host = getRemoteHostPlatform('linux-x64')
const winHost = getRemoteHostPlatform('win32-x64')
const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const LOCK_STARTED_AT_MS = 1_700_000_000_000
const LOCK_LSTART_UTC = 'Tue Nov 14 22:13:20 2023'

const remoteState = vi.hoisted(() => ({
  activationActive: '0.1.0+a67f' as string | null,
  readinessOutput: '',
  livenessOutput: 'DEAD',
  fenceProbeOutput: 'OPEN',
  transactionRecord: { state: 'absent' } as { state: 'absent' } | { state: 'present'; raw: string },
  lockRecord: { state: 'absent' } as { state: 'absent' } | { state: 'present'; raw: string },
  runtimeRecord: { state: 'absent' } as { state: 'absent' } | { state: 'present'; raw: string },
  pidProbeOutput: 'UNAME=Darwin\nMACHINE=\nBOOT=\nSTATE=DEAD\n',
  windowsOwnerAdmissionOutput: 'CLEAR',
  recoveryResult: { outcome: 'none' } as ActivationRecovery.OrcadActivationRecoveryResult,
  recoveryCalls: 0,
  commands: [] as string[]
}))

vi.mock('../install/orcad-remote-context', async (importOriginal) => ({
  ...(await importOriginal<typeof RemoteContext>()),
  resolveOrcadRemoteContext: async <Target extends OrcadHostTarget = SshTarget>(
    target: Target,
    connection: OrcadHostTransport
  ) => ({
    activationRecord: {
      schemaVersion: 1 as const,
      active: remoteState.activationActive,
      activatedAt: '2026-12-07T00:00:00.000Z',
      previous: null,
      snapshot: null
    },
    serverTarget: 'linux-x64-glibc' as const,
    connection,
    host,
    remoteHome: '/home/dev',
    target,
    userDataDir: '/home/dev/.orca'
  })
}))

vi.mock('../install/orcad-remote-record-file', async (importOriginal) => ({
  ...(await importOriginal<typeof RecordFile>()),
  readBoundedOrcadRemoteRecord: async (_target: unknown, path: string) => {
    if (path.endsWith(ORCAD_LOCK_FILE_NAME)) {
      return remoteState.lockRecord
    }
    if (path.endsWith(PRIMARY_RUNTIME_METADATA_FILE)) {
      return remoteState.runtimeRecord
    }
    if (path.endsWith('orcad-activation.transaction.json')) {
      return remoteState.transactionRecord
    }
    if (path.endsWith('orcad-active.json')) {
      return {
        state: 'present' as const,
        raw: JSON.stringify({
          schemaVersion: 1,
          active: remoteState.activationActive,
          activatedAt: '2026-12-07T00:00:00.000Z',
          previous: null,
          snapshot: null
        })
      }
    }
    return { state: 'absent' as const }
  }
}))

vi.mock('../activation/orcad-activation-recovery', async (importOriginal) => ({
  ...(await importOriginal<typeof ActivationRecovery>()),
  recoverInterruptedOrcadActivation: async () => {
    remoteState.recoveryCalls += 1
    return remoteState.recoveryResult
  }
}))

vi.mock('../install/orcad-remote-runtime-control', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeControl>()),
  execOrcadRemote: async (_target: unknown, command: string) => {
    remoteState.commands.push(command)
    if (command.startsWith('head -c ')) {
      return remoteState.readinessOutput
    }
    if (command.includes('owner-admission')) {
      return remoteState.windowsOwnerAdmissionOutput
    }
    if (command.includes("printf 'MACHINE=%s\\n'")) {
      return remoteState.pidProbeOutput
    }
    if (command.includes('orcad_reused()')) {
      return remoteState.livenessOutput
    }
    if (command.includes('echo LOCKED') || command.includes('echo OPEN')) {
      return remoteState.fenceProbeOutput
    }
    return ''
  }
}))

function lockJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    pid: 4242,
    startedAtMs: LOCK_STARTED_AT_MS,
    identity: '1000',
    version: '0.1.0+a67f',
    acquiredAt: '2026-12-07T10:00:00.000Z',
    nonce: 'nonce-1',
    role: 'orcad',
    ...overrides
  })
}

function runtimeJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    runtimeId: 'rt-live',
    pid: 4242,
    transports: [
      { kind: 'unix', endpoint: '/home/dev/.orca/orca.sock' },
      { kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }
    ],
    authToken: 'token',
    startedAt: LOCK_STARTED_AT_MS,
    ...overrides
  })
}

describe('orcad live lock-holder evaluator', () => {
  it('recovers live PID and bound WebSocket endpoint when incarnation matches', () => {
    const result = evaluateLiveOrcadLockHolder({
      lockRecord: { state: 'present', raw: lockJson() },
      runtimeRecord: { state: 'present', raw: runtimeJson() },
      hostMachineId: null,
      hostBootId: null,
      pidProbe: (pid) =>
        pid === 4242
          ? { liveness: 'LIVE', startedAtMs: LOCK_STARTED_AT_MS, platform: 'darwin' }
          : { liveness: 'DEAD' }
    })
    expect(result).toEqual({
      state: 'live',
      pid: 4242,
      boundEndpoint: 'ws://127.0.0.1:6800',
      boundPort: 6800,
      source: 'orcad.lock',
      role: 'orcad'
    })
  })

  it('rejects a reused PID whose start time or Linux start ticks differ from orcad.lock', () => {
    const darwinReused = evaluateLiveOrcadLockHolder({
      lockRecord: { state: 'present', raw: lockJson({ pid: 4242 }) },
      runtimeRecord: { state: 'present', raw: runtimeJson({ pid: 4242 }) },
      hostMachineId: null,
      hostBootId: null,
      pidProbe: () => ({
        liveness: 'LIVE',
        startedAtMs: LOCK_STARTED_AT_MS + 60_000,
        platform: 'darwin'
      })
    })
    expect(darwinReused).toEqual({ state: 'absent' })

    const linuxReused = evaluateLiveOrcadLockHolder({
      lockRecord: {
        state: 'present',
        raw: lockJson({ pid: 4242, linuxStartTicks: '1000', bootId: 'boot-1' })
      },
      runtimeRecord: { state: 'present', raw: runtimeJson({ pid: 4242 }) },
      hostMachineId: 'a'.repeat(32),
      hostBootId: 'boot-1',
      pidProbe: () => ({
        liveness: 'LIVE',
        linuxStartTicks: '9999',
        bootId: 'boot-1',
        platform: 'linux'
      })
    })
    expect(linuxReused).toEqual({ state: 'absent' })

    // Live PID without verifiable incarnation must not be classified as live.
    const unverifiable = evaluateLiveOrcadLockHolder({
      lockRecord: { state: 'present', raw: lockJson({ pid: 4242, startedAtMs: null }) },
      runtimeRecord: { state: 'absent' },
      hostMachineId: null,
      hostBootId: null,
      pidProbe: () => ({ liveness: 'LIVE', startedAtMs: LOCK_STARTED_AT_MS, platform: 'darwin' })
    })
    expect(unverifiable.state).toBe('unverifiable')
  })

  it('ignores orca-runtime.json endpoint when its PID does not match the live lock holder', () => {
    const result = evaluateLiveOrcadLockHolder({
      lockRecord: { state: 'present', raw: lockJson({ pid: 4242 }) },
      runtimeRecord: { state: 'present', raw: runtimeJson({ pid: 9999 }) },
      hostMachineId: null,
      hostBootId: null,
      pidProbe: (pid) =>
        pid === 4242
          ? { liveness: 'LIVE', startedAtMs: LOCK_STARTED_AT_MS, platform: 'darwin' }
          : { liveness: 'DEAD' }
    })
    expect(result).toEqual({
      state: 'live',
      pid: 4242,
      boundEndpoint: null,
      boundPort: null,
      source: 'orcad.lock',
      role: 'orcad'
    })
  })

  it('treats a previous-boot lock on the same machine as dead even if the PID was reused', () => {
    const hostMachineId = 'a'.repeat(32)
    const result = evaluateLiveOrcadLockHolder({
      lockRecord: {
        state: 'present',
        raw: lockJson({ pid: 4242, machineIdentity: hostMachineId, bootId: 'boot-old' })
      },
      runtimeRecord: { state: 'present', raw: runtimeJson({ pid: 4242 }) },
      hostMachineId,
      hostBootId: 'boot-new',
      pidProbe: () => ({ liveness: 'LIVE', startedAtMs: LOCK_STARTED_AT_MS, platform: 'linux' })
    })
    expect(result).toEqual({ state: 'absent' })
  })

  it('fails closed as unverifiable when orcad.lock belongs to another machine or is malformed', () => {
    expect(
      evaluateLiveOrcadLockHolder({
        lockRecord: {
          state: 'present',
          raw: lockJson({ machineIdentity: 'b'.repeat(32), bootId: 'boot-foreign' })
        },
        runtimeRecord: { state: 'absent' },
        hostMachineId: 'a'.repeat(32),
        hostBootId: 'boot-local',
        pidProbe: () => ({ liveness: 'LIVE', startedAtMs: LOCK_STARTED_AT_MS })
      }).state
    ).toBe('unverifiable')

    expect(
      evaluateLiveOrcadLockHolder({
        lockRecord: { state: 'present', raw: '{truncated' },
        runtimeRecord: { state: 'absent' },
        hostMachineId: null,
        hostBootId: null,
        pidProbe: () => ({ liveness: 'DEAD' })
      }).state
    ).toBe('unverifiable')
  })

  it('fails closed as unverifiable on runtime-only wall-time mismatch after a forward clock step', () => {
    const shifted = evaluateLiveOrcadLockHolder({
      lockRecord: { state: 'absent' },
      runtimeRecord: { state: 'present', raw: runtimeJson({ pid: 4242 }) },
      hostMachineId: 'a'.repeat(32),
      hostBootId: 'boot-1',
      pidProbe: () => ({
        liveness: 'LIVE',
        startedAtMs: LOCK_STARTED_AT_MS + 10_000,
        linuxStartTicks: '1000',
        bootId: 'boot-1',
        platform: 'linux'
      })
    })
    expect(shifted.state).toBe('unverifiable')

    const live = evaluateLiveOrcadLockHolder({
      lockRecord: { state: 'absent' },
      runtimeRecord: { state: 'present', raw: runtimeJson({ pid: 4242 }) },
      hostMachineId: 'a'.repeat(32),
      hostBootId: 'boot-1',
      pidProbe: () => ({
        liveness: 'LIVE',
        startedAtMs: LOCK_STARTED_AT_MS - 5_000,
        platform: 'linux'
      })
    })
    expect(live).toEqual({
      state: 'live',
      pid: 4242,
      boundEndpoint: 'ws://127.0.0.1:6800',
      boundPort: 6800,
      source: 'orca-runtime.json',
      role: 'orcad'
    })

    expect(
      evaluateLiveOrcadLockHolder({
        lockRecord: { state: 'absent' },
        runtimeRecord: { state: 'present', raw: runtimeJson({ pid: 4242 }) },
        hostMachineId: null,
        hostBootId: null,
        pidProbe: () => ({ liveness: 'DEAD' })
      })
    ).toEqual({ state: 'absent' })
  })

  it('handles malformed transport entries without throwing while preserving valid arrays and legacy transport', () => {
    expect(parseRuntimeMetadataEndpoint('{"pid":4242,"transports":[null]}')).toEqual({
      pid: 4242,
      boundEndpoint: null,
      boundPort: null,
      startedAt: null
    })

    expect(
      parseRuntimeMetadataEndpoint(
        JSON.stringify({
          pid: 4242,
          transports: [null, 'bad', { kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }],
          startedAt: LOCK_STARTED_AT_MS
        })
      )
    ).toEqual({
      pid: 4242,
      boundEndpoint: 'ws://127.0.0.1:6800',
      boundPort: 6800,
      startedAt: LOCK_STARTED_AT_MS
    })

    expect(
      parseRuntimeMetadataEndpoint(
        JSON.stringify({
          runtimeId: 'rt-legacy',
          pid: 55,
          transport: { kind: 'websocket', endpoint: 'ws://127.0.0.1:6802' },
          authToken: null,
          startedAt: 1
        })
      )
    ).toEqual({ pid: 55, boundEndpoint: 'ws://127.0.0.1:6802', boundPort: 6802, startedAt: 1 })

    expect(
      parseRuntimeMetadataEndpoint(
        runtimeJson({ transports: [{ kind: 'websocket', endpoint: 'http://127.0.0.1:6800' }] })
      )
    ).toEqual({ pid: 4242, boundEndpoint: null, boundPort: null, startedAt: LOCK_STARTED_AT_MS })
  })

  describeOnPosix('POSIX PID and host-identity probe command', () => {
    it('reports LIVE with start time for a running process and DEAD for an exited process', () => {
      const liveOut = execFileSync(
        '/bin/sh',
        ['-c', posixPidAndHostIdentityProbeCommand(process.pid)],
        { encoding: 'utf8' }
      )
      const parsedLive = parsePosixPidAndHostIdentityProbe(liveOut)
      expect(parsedLive.liveness).toBe('LIVE')
      expect(parsedLive.startedAtMs).not.toBeNull()

      const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)'])
      const deadOut = execFileSync(
        '/bin/sh',
        ['-c', posixPidAndHostIdentityProbeCommand(dead.pid)],
        { encoding: 'utf8' }
      )
      expect(parsePosixPidAndHostIdentityProbe(deadOut).liveness).toBe('DEAD')
    })
  })
})

describe('desktop fallback discovery when slot markers are empty or stale', () => {
  const sshTarget = { id: 'target-1', label: 'devbox', generation: 1 } as SshTarget
  const connection = {
    getTarget: () => sshTarget
  } as unknown as OrcadHostTransport
  const environment = {
    id: 'env-1',
    name: 'devbox',
    connectionDependency: 'ssh-tunnel',
    orcadDeployment: {
      kind: 'ssh',
      sshTargetId: 'target-1',
      sshTargetGeneration: 1,
      localPort: 16768,
      remotePort: 6768
    },
    sshAccess: {
      sshTargetId: 'target-1',
      sshTargetGeneration: 1,
      localPort: 16768,
      remotePort: 6768
    }
  } as unknown as KnownRuntimeEnvironment

  beforeEach(() => {
    remoteState.activationActive = '0.1.0+a67f'
    remoteState.readinessOutput = ''
    remoteState.livenessOutput = 'DEAD'
    remoteState.fenceProbeOutput = 'OPEN'
    remoteState.transactionRecord = { state: 'absent' }
    remoteState.lockRecord = { state: 'absent' }
    remoteState.runtimeRecord = { state: 'absent' }
    remoteState.pidProbeOutput = 'UNAME=Darwin\nMACHINE=\nBOOT=\nSTATE=DEAD\n'
    remoteState.windowsOwnerAdmissionOutput = 'CLEAR'
    remoteState.recoveryResult = { outcome: 'none' }
    remoteState.recoveryCalls = 0
    remoteState.commands = []
  })

  it('recovers bound port 6800 from orcad.lock + orca-runtime.json when .orcad-readiness is empty', async () => {
    remoteState.lockRecord = { state: 'present', raw: lockJson({ pid: 4242 }) }
    remoteState.runtimeRecord = { state: 'present', raw: runtimeJson({ pid: 4242 }) }
    remoteState.pidProbeOutput = `UNAME=Darwin\nMACHINE=\nBOOT=\nSTATE=LIVE\nLSTART=${LOCK_LSTART_UTC}\n`

    const resolved = await resolveManagedOrcadTunnelPort({
      environment,
      target: sshTarget,
      connection
    })
    const published = await readManagedOrcadPublishedPort({
      environment,
      target: sshTarget,
      connection
    })
    expect(resolved).toBe(6800)
    expect(published).toBe(6800)
  })

  it('falls back to saved remotePort 6768 when both .orcad-readiness and live lock holder are absent', async () => {
    remoteState.lockRecord = { state: 'present', raw: lockJson({ pid: 4242 }) }
    remoteState.runtimeRecord = { state: 'present', raw: runtimeJson({ pid: 4242 }) }
    remoteState.pidProbeOutput = 'UNAME=Darwin\nMACHINE=\nBOOT=\nSTATE=DEAD\n'

    expect(
      await resolveManagedOrcadTunnelPort({ environment, target: sshTarget, connection })
    ).toBe(6768)
    expect(
      await readManagedOrcadPublishedPort({ environment, target: sshTarget, connection })
    ).toBeNull()
  })

  it('Windows probe does not return absent when owner-admission reports a different live PID', async () => {
    remoteState.lockRecord = { state: 'present', raw: lockJson({ pid: 1111 }) }
    remoteState.runtimeRecord = { state: 'present', raw: runtimeJson({ pid: 1111 }) }
    remoteState.windowsOwnerAdmissionOutput = 'LIVE orcad.lock 2222 2026-12-07T10:05:00.000Z'

    const holder = await probeLiveOrcadLockHolder({
      conn: connection,
      host: winHost,
      remoteHome: 'C:\\Users\\dev',
      userDataDir: 'C:\\Users\\dev\\.orca'
    })
    expect(holder.state).toBe('unverifiable')
  })

  it('wakeStoppedManagedOrcad returns serving without spawning when .orcad-pid is dead, no recovery is pending, and orcad.lock holder is live', async () => {
    remoteState.livenessOutput = 'DEAD'
    remoteState.lockRecord = { state: 'present', raw: lockJson({ pid: 4242 }) }
    remoteState.runtimeRecord = { state: 'present', raw: runtimeJson({ pid: 4242 }) }
    remoteState.pidProbeOutput = `UNAME=Darwin\nMACHINE=\nBOOT=\nSTATE=LIVE\nLSTART=${LOCK_LSTART_UTC}\n`

    const onStarting = vi.fn()
    const slot: OrcadSlotOptions = {
      conn: connection,
      host,
      remoteHome: '/home/dev',
      nodePath: 'node',
      userDataDir: '/home/dev/.orca',
      bindHost: '127.0.0.1',
      port: 6768
    }

    const wake = await wakeStoppedManagedOrcad(slot, onStarting)
    expect(wake).toEqual({ outcome: 'serving' })
    expect(remoteState.recoveryCalls).toBe(0)
    expect(onStarting).not.toHaveBeenCalled()
    expect(remoteState.commands.some((cmd) => cmd.includes('nohup'))).toBe(false)
  })

  it('wakeStoppedManagedOrcad reconciles an interrupted activation before taking the live lock-holder serving shortcut', async () => {
    remoteState.livenessOutput = 'DEAD'
    remoteState.fenceProbeOutput = 'LOCKED'
    remoteState.transactionRecord = {
      state: 'present',
      raw: JSON.stringify({
        schemaVersion: 1,
        operation: 'activate',
        transactionId: 'tx-1',
        startedAt: '2026-12-07T10:00:00.000Z',
        updatedAt: '2026-12-07T10:00:05.000Z',
        phase: 'incumbent-stopped',
        candidateVersion: '0.2.0+new',
        appVersion: '0.2.0',
        recordBefore: {
          schemaVersion: 1,
          active: '0.1.0+a67f',
          activatedAt: '2026-12-07T00:00:00.000Z',
          previous: null,
          snapshot: null
        },
        snapshot: { state: 'captured', dirName: 'snap-1' }
      })
    }
    remoteState.lockRecord = { state: 'present', raw: lockJson({ pid: 4242 }) }
    remoteState.runtimeRecord = { state: 'present', raw: runtimeJson({ pid: 4242 }) }
    remoteState.pidProbeOutput = `UNAME=Darwin\nMACHINE=\nBOOT=\nSTATE=LIVE\nLSTART=${LOCK_LSTART_UTC}\n`
    const recoveredReadiness = {
      runtimeId: 'rt-b',
      boundEndpoint: 'ws://127.0.0.1:6800',
      advertisedEndpoint: null,
      managedWslCliReconciliation: 'settled' as const,
      pairing: { available: false as const, reason: 'disabled_by_operator' as const, guidance: '' }
    }
    remoteState.recoveryResult = {
      outcome: 'recovered',
      resolution: 'committed',
      activeVersion: '0.2.0+new',
      readiness: recoveredReadiness
    }

    const onStarting = vi.fn()
    const slot: OrcadSlotOptions = {
      conn: connection,
      host,
      remoteHome: '/home/dev',
      nodePath: 'node',
      userDataDir: '/home/dev/.orca',
      bindHost: '127.0.0.1',
      port: 6768
    }

    const wake = await wakeStoppedManagedOrcad(slot, onStarting)
    expect(remoteState.recoveryCalls).toBe(1)
    expect(wake).toEqual({ outcome: 'started', readiness: recoveredReadiness })
    expect(onStarting).toHaveBeenCalledTimes(1)
  })

  it('wakeStoppedManagedOrcad returns unverifiable when .orcad-pid is dead and orcad.lock is malformed', async () => {
    remoteState.livenessOutput = 'DEAD'
    remoteState.lockRecord = { state: 'present', raw: '{garbled' }

    const onStarting = vi.fn()
    const slot: OrcadSlotOptions = {
      conn: connection,
      host,
      remoteHome: '/home/dev',
      nodePath: 'node',
      userDataDir: '/home/dev/.orca',
      bindHost: '127.0.0.1',
      port: 6768
    }

    const wake = await wakeStoppedManagedOrcad(slot, onStarting)
    expect(wake).toEqual({ outcome: 'unverifiable' })
    expect(onStarting).not.toHaveBeenCalled()
    expect(remoteState.commands.some((cmd) => cmd.includes('nohup'))).toBe(false)
  })

  it('wakeStoppedManagedOrcad returns unverifiable without launching when orcad.lock is absent and runtime-only btime stepped forward', async () => {
    remoteState.livenessOutput = 'DEAD'
    remoteState.lockRecord = { state: 'absent' }
    remoteState.runtimeRecord = { state: 'present', raw: runtimeJson({ pid: 4242 }) }
    // Linux btime shifted forward by 20s from LOCK_STARTED_AT_MS (1_700_000_000 s).
    remoteState.pidProbeOutput =
      'UNAME=Linux\nMACHINE=\nBOOT=boot-1\nSTATE=LIVE\nSTAT=4242 (orcad) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 100 0 0\nBTIME=1700000020\nCLK_TCK=100\n'

    const onStarting = vi.fn()
    const slot: OrcadSlotOptions = {
      conn: connection,
      host,
      remoteHome: '/home/dev',
      nodePath: 'node',
      userDataDir: '/home/dev/.orca',
      bindHost: '127.0.0.1',
      port: 6768
    }

    const wake = await wakeStoppedManagedOrcad(slot, onStarting)
    expect(wake).toEqual({ outcome: 'unverifiable' })
    expect(onStarting).not.toHaveBeenCalled()
    expect(remoteState.commands.some((cmd) => cmd.includes('nohup'))).toBe(false)
  })
})
