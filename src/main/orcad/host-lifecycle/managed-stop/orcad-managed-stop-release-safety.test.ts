import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  claimOrcadManagedStopDecision,
  readOrcadManagedStopDecision
} from './orcad-managed-stop-decision'
import { orcadManagedStopRequestPath } from './orcad-managed-stop-request'
import { completeOrcadManagedStop } from './orcad-managed-stop-completion'
import { installOrcadStopRequestListeners } from './orcad-stop-request-listener'
import { retireOrcadDaemonIfIdle } from '../../daemon/orcad-daemon-retirement'
import type { DaemonIdleRetirementResult } from '../../../daemon/providers/adapter/daemon-pty-adapter-options'
import type { OrcadManagedStopRequest } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import {
  TerminalUpdateAdmission,
  TerminalUpdateAdmissionClosedError
} from '../../../runtime/terminal/stop/terminal-update-admission'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../../../daemon/transport/client/daemon-client-listener-registry'
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import { spawnRelayedCodexAppServerConnection } from '../../../codex/app-server/codex-app-server-connection'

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

function writeInstanceLock(request: OrcadManagedStopRequest): void {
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
}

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

describe('managed stop admission', () => {
  it('honors a committed dispatch after staged cleanup fails and admission expires', async () => {
    const request = makeManagedStopRequest(makeTempDir('orca-managed-stop-cleanup-'), {
      schemaVersion: 2,
      admissionDeadline: 100
    })
    vi.resetModules()
    let failStagedCleanup = true
    vi.doMock('node:fs', async (importOriginal) => {
      const fs = await importOriginal<{ rmSync: typeof rmSync }>()
      const remove: typeof fs.rmSync = (path, options) => {
        if (failStagedCleanup && String(path).endsWith('.staged')) {
          failStagedCleanup = false
          throw new Error('staged decision is temporarily locked')
        }
        fs.rmSync(path, options)
      }
      return { ...fs, rmSync: remove }
    })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { claimOrcadManagedStopDecision: claim } = await import('./orcad-managed-stop-decision')
      expect(claim(request, 'dispatched', () => true)).toBe('dispatched')
      expect(readOrcadManagedStopDecision(request)).toBe('dispatched')
      expect(claim(request, 'dispatched', () => false)).toBe('dispatched')
    } finally {
      warning.mockRestore()
      vi.doUnmock('node:fs')
      vi.resetModules()
    }
  })

  it('cancels late requests after admission has reopened and claims a fresh fence', async () => {
    // Other shutdown tests exercise process-wide exit admission. Use a fresh host instance here.
    vi.resetModules()
    const { bindOrcadStopTerminalAdmission } = await import('./orcad-stop-terminal-admission')
    const { installOrcadStopRequestListeners: listen } =
      await import('./orcad-stop-request-listener')
    vi.useFakeTimers()
    const admission = new TerminalUpdateAdmission(async () => [])
    bindOrcadStopTerminalAdmission(admission)
    const root = makeTempDir('orca-managed-stop-delayed-')
    const original = makeManagedStopRequest(root, { schemaVersion: 2 })
    const request = { ...original, admissionDeadline: admission.close(100, original.transactionId) }
    writeInstanceLock(request)
    const requestPath = orcadManagedStopRequestPath(request.instance)
    const stopped: OrcadManagedStopRequest[] = []
    const listener = listen(
      (stop) => {
        if (stop) {
          stopped.push(stop)
        }
      },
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
      await vi.advanceTimersByTimeAsync(110)
      ;(await admission.admit(undefined)).release()
      await expect(
        completeOrcadManagedStop(request, {
          probeProcess: () => 'alive',
          startedAtMs: () => request.instance.startedAtMs,
          sleep: async () => {
            await vi.advanceTimersByTimeAsync(100)
          },
          attempts: 1
        })
      ).resolves.toBe('live')
      expect(readOrcadManagedStopDecision(request)).toBe('canceled')
      expect(stopped).toEqual([])

      const transactionId = '11111111-2222-4333-8444-555555555553'
      const replacement = {
        ...request,
        transactionId,
        admissionDeadline: admission.close(500, transactionId)
      }
      admission.close(0, request.transactionId)
      admission.close(0)
      admission.close(2_000)
      writeFileSync(requestPath, JSON.stringify(replacement))
      await vi.advanceTimersByTimeAsync(100)
      expect(stopped).toEqual([replacement])
      expect(readOrcadManagedStopDecision(replacement)).toBe('dispatched')
      await vi.advanceTimersByTimeAsync(500)
      await expect(admission.admit(undefined)).rejects.toBeInstanceOf(
        TerminalUpdateAdmissionClosedError
      )
    } finally {
      listener.close()
    }
  })

  it('refuses a Codex direct fallback paused after the daemon refused its spawn', async () => {
    const admission = new TerminalUpdateAdmission(async () => [])
    const atFallback = Promise.withResolvers<void>()
    const continueFallback = Promise.withResolvers<void>()
    let attempts = 0
    let relayRequested = false
    installTestRelay(
      async (type) => {
        relayRequested = type === 'relaySpawn'
        return { refused: 'unavailable' }
      },
      async () => {
        if (++attempts === 2) {
          atFallback.resolve()
          await continueFallback.promise
        }
        return (await admission.admit(undefined)).release
      }
    )
    const launch = spawnRelayedCodexAppServerConnection({
      chatKey: 'fenced-fallback',
      only: 'spawn'
    })(testLaunch())
    await Promise.race([atFallback.promise, launch])
    admission.close(5_000)
    continueFallback.resolve()
    await expect(launch).rejects.toBeInstanceOf(TerminalUpdateAdmissionClosedError)
    expect(relayRequested).toBe(true)
  })
})

function testLaunch() {
  return { command: process.execPath, args: ['-e', ''], cwd: tmpdir() }
}

function installTestRelay(
  request: (type: string) => Promise<unknown>,
  admitSpawn: () => Promise<() => void>
): void {
  const client = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true,
      providerRelayKeep: true,
      pid: process.pid,
      launchNonce: 'test-daemon'
    }),
    onEvent: () => () => {},
    connectedListeners: new DaemonClientListeners<() => void>(),
    onConnectionClosed: () => () => {},
    request: async (type: string) =>
      type === 'probeProviderCwd' ? { outcome: 'ok' } : request(type)
  }
  installProviderRelayRoute({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the relay client's connected request surface is used.
    current: async () => client as unknown as DaemonClient,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null,
    admitSpawn
  })
}

describe('managed-stop shutdown deadline safety (STA-20129)', () => {
  it('prevents aborted or superseded retirement replies from releasing another operation fence while still proving late retirement', async () => {
    vi.useFakeTimers()
    const firstReply = Promise.withResolvers<DaemonIdleRetirementResult>()
    const firstRelease = vi.fn()
    const firstCount = vi.fn(async () => 0)

    const firstAttempt = retireOrcadDaemonIfIdle({
      request: () => firstReply.promise,
      releaseFence: firstRelease,
      countLiveSessions: firstCount,
      timeoutMs: 25.5
    })

    await vi.advanceTimersByTimeAsync(25)
    const firstOutcome = await firstAttempt
    expect(firstOutcome.retirement).toBe('unverifiable')
    expect(firstRelease).not.toHaveBeenCalled()
    expect(firstOutcome.lateRetirement).toBeDefined()

    // Start a second retirement operation while the first reply is still pending.
    const secondReply = Promise.withResolvers<DaemonIdleRetirementResult>()
    const secondRelease = vi.fn()
    const secondAttempt = retireOrcadDaemonIfIdle({
      request: () => secondReply.promise,
      releaseFence: secondRelease,
      countLiveSessions: async () => 0,
      timeoutMs: 5_000
    })

    // First attempt's late refusal must not release the second operation's fence.
    firstReply.resolve({ state: 'busy', liveSessions: 1 })
    await expect(firstOutcome.lateRetirement).resolves.toBe(false)
    expect(firstRelease).not.toHaveBeenCalled()
    expect(secondRelease).not.toHaveBeenCalled()

    // Second attempt's own definitive refusal still releases its fence.
    secondReply.resolve({ state: 'busy', liveSessions: 1 })
    await expect(secondAttempt).resolves.toMatchObject({ retirement: 'live', liveSessions: 1 })
    expect(secondRelease).toHaveBeenCalledTimes(1)

    // Aborted retirement with late retiring reply proves retirement to recovery without touching fence.
    const controller = new AbortController()
    const lateRetiring = Promise.withResolvers<DaemonIdleRetirementResult>()
    const abortedRelease = vi.fn()
    const abortedCount = vi.fn(async () => 0)
    const abortedAttempt = retireOrcadDaemonIfIdle({
      signal: controller.signal,
      request: () => lateRetiring.promise,
      releaseFence: abortedRelease,
      countLiveSessions: abortedCount,
      timeoutMs: 5_000
    })
    controller.abort()
    const abortedOutcome = await abortedAttempt
    expect(abortedOutcome.retirement).toBe('unverifiable')
    expect(abortedCount).not.toHaveBeenCalled()
    expect(abortedRelease).not.toHaveBeenCalled()

    lateRetiring.resolve({ state: 'retiring' })
    await expect(abortedOutcome.lateRetirement).resolves.toBe(true)
    expect(abortedRelease).not.toHaveBeenCalled()
  })

  it('withdraws an unclaimed canceled stop request so a later transaction can claim shutdown', async () => {
    vi.useFakeTimers()
    const root = makeTempDir('orca-managed-stop-cancel-')
    const canceledRequest = makeManagedStopRequest(root, {
      transactionId: '11111111-2222-4333-8444-555555555551'
    })
    const followUpRequest = makeManagedStopRequest(root, {
      transactionId: '11111111-2222-4333-8444-555555555552'
    })
    const received: OrcadManagedStopRequest[] = []

    writeInstanceLock(canceledRequest)
    expect(claimOrcadManagedStopDecision(canceledRequest, 'canceled')).toBe('canceled')
    const requestPath = orcadManagedStopRequestPath(canceledRequest.instance)
    writeFileSync(requestPath, JSON.stringify(canceledRequest))

    const listener = installOrcadStopRequestListeners(
      (managedStop) => {
        if (managedStop) {
          received.push(managedStop)
        }
      },
      {
        installRoot: root,
        managedStop: {
          version: canceledRequest.version,
          runtimeId: canceledRequest.runtimeId,
          instance: canceledRequest.instance
        },
        pollIntervalMs: 100
      }
    )

    try {
      expect(existsSync(requestPath)).toBe(false)
      expect(received).toHaveLength(0)

      writeFileSync(requestPath, JSON.stringify(followUpRequest))
      await vi.advanceTimersByTimeAsync(150)

      expect(readOrcadManagedStopDecision(followUpRequest)).toBe('dispatched')
      expect(received.map((item) => item.transactionId)).toEqual([followUpRequest.transactionId])
    } finally {
      listener.close()
    }
  })
})
