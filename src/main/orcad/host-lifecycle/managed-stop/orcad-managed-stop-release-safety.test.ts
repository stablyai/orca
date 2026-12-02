import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  persistOrcadCompletedStopReceipt,
  readOrcadDaemonRetirementRecord
} from './orcad-completed-stop-receipt'
import {
  claimOrcadManagedStopDecision,
  readOrcadManagedStopDecision
} from './orcad-managed-stop-decision'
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
import type { DaemonIdleRetirementResult } from '../../../daemon/providers/adapter/daemon-pty-runtime-state'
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
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('managed-stop shutdown deadline safety (STA-20129)', () => {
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
      writeInstanceLock(request)
      writeFileSync(orcadManagedStopRequestPath(request.instance), JSON.stringify(request))
      await vi.advanceTimersByTimeAsync(150)

      expect(readOrcadManagedStopDecision(request)).toBe('dispatched')
      expect(stopCalled).toBe(false)
      expect(observedSignal?.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS)
      expect(observedSignal?.aborted).toBe(true)
      expect(stopCalled).toBe(true)
      expect(exits).toEqual([0])
      expect(ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS + ORCAD_SHUTDOWN_DEADLINE_MS).toBeLessThan(
        ORCAD_STOP_COMPLETION_BUDGET_MS
      )

      lateRetire.resolve({ retirement: 'retired', liveSessions: 0, reason: null })
      await Promise.resolve()
      await Promise.resolve()
      expect(readOrcadDaemonRetirementRecord(request)).toBeNull()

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
    expect(requestShutdown('SIGTERM')).toBe(false)

    await vi.advanceTimersByTimeAsync(
      ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS + ORCAD_SHUTDOWN_DEADLINE_MS
    )
    expect(retracted).toBe(true)
    expect(exits).toEqual([1])
  })

  it('enforces the 15-second shutdown budget from entry into stop() even when preparation finishes immediately', async () => {
    vi.useFakeTimers()
    const exits: number[] = []
    let retracted = false
    const requestShutdown = installOrcadShutdownSignals(
      () => new Promise<void>(() => {}),
      ORCAD_SHUTDOWN_DEADLINE_MS,
      { exit: (code) => exits.push(code) }
    )

    expect(
      requestShutdown(
        'stop request',
        () => {
          retracted = true
        },
        0,
        {
          run: async () => {},
          deadlineMs: ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS
        }
      )
    ).toBe(true)

    await vi.advanceTimersByTimeAsync(ORCAD_SHUTDOWN_DEADLINE_MS)
    expect(retracted).toBe(true)
    expect(exits).toEqual([1])
  })

  it('prevents aborted or superseded retirement replies from releasing another operation fence while still proving late retirement', async () => {
    vi.useFakeTimers()
    const firstReply = Promise.withResolvers<DaemonIdleRetirementResult>()
    const firstRelease = vi.fn()
    const firstCount = vi.fn(async () => 0)

    const firstAttempt = retireOrcadDaemonIfIdle({
      request: () => firstReply.promise,
      releaseFence: firstRelease,
      countLiveSessions: firstCount,
      timeoutMs: 1_000
    })

    await vi.advanceTimersByTimeAsync(1_000)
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
