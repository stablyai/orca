import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileSocketWiring } from '../../rpc/mobile/mobile-socket-wiring'
import type * as RateGateModule from '../director/relay-assign-rate-gate'
import type { RelayAssignment } from '../director/relay-http-client'
import type { RelayControlOriginOptions } from './relay-control-origin-options'
import type { RelayOriginPoolOptions } from './relay-origin-pool-options'
import { RelayOriginPool } from './relay-origin-pool'

const origins = vi.hoisted(() => {
  class FakeOrigin {
    static openFailure: Error | null = null
    live = false
    openedWith: { degraded?: boolean } | undefined
    rebind = vi.fn(async (): Promise<void> => {
      throw new Error('relay_rebind_rejected')
    })
    readonly pendingRequestCount = 0
    readonly controlLeaseExpiresAt = 1_800_000_000_000 + 60 * 60_000

    constructor(readonly options: RelayControlOriginOptions) {
      created.push(this)
    }

    get cellUrl(): string {
      return this.options.assignment.cellUrl
    }

    get availableControl(): object | null {
      return this.live ? {} : null
    }

    async open(options?: { degraded?: boolean }): Promise<void> {
      this.openedWith = options
      if (FakeOrigin.openFailure) {
        throw FakeOrigin.openFailure
      }
      this.live = true
    }

    hasLiveControl(): boolean {
      return this.live
    }

    refreshAuthorization(): void {}
    updateAssignment(): void {}
    closeNow(): void {
      this.live = false
    }

    drop(code: number): void {
      this.live = false
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pool only compares the origin by identity and calls the members FakeOrigin implements.
      this.options.onClose(this as never, code)
    }
  }
  const created: FakeOrigin[] = []
  return { FakeOrigin, created }
})

vi.mock('./relay-control-origin', () => ({ RelayControlOrigin: origins.FakeOrigin }))
// The shared gate captured the real Date.now at import; pace on the faked clock instead.
vi.mock('../director/relay-assign-rate-gate', async (importOriginal) => {
  const gate = await importOriginal<typeof RateGateModule>()
  return {
    ...gate,
    sharedRelayAssignRateGate: new gate.RelayAssignRateGate({ now: () => Date.now() })
  }
})

const CELL = 'https://cell.example.test'
const ASSIGNMENT: RelayAssignment = { v: 1, cellUrl: CELL, assignmentEpoch: 1, lease: 'lease' }
let hostCount = 0

let random = 0.999

async function openPool(
  director: typeof fetch = async () => Response.json({ ...ASSIGNMENT, assignmentEpoch: 2 }),
  extra: Partial<RelayOriginPoolOptions> = {}
): Promise<RelayOriginPool> {
  const pool = new RelayOriginPool({
    directorUrl: 'https://director.example.test',
    // A fresh host per test keeps the shared director pacing out of the way.
    relayHostId: `pool-recovery-host-${++hostCount}`,
    identity: { userId: 'user-1', profileId: 'profile-1', organizationId: 'org-1' },
    keypair: { publicKey: new Uint8Array(32), secretKey: new Uint8Array(32), publicKeyB64: '' },
    appVersion: '1.2.3',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked origins never touch the wiring.
    mobileSocketWiring: {} as MobileSocketWiring,
    isCurrent: () => true,
    onStatus: () => {},
    fetch: director,
    // Puts every jittered wait near its cap; each test closes the pool first.
    random: () => random,
    now: () => 1_800_000_000_000,
    ...extra
  })
  await pool.openInitial(ASSIGNMENT, 'relay-jwt')
  return pool
}

/** Runs the pending recovery attempt now (as Pair does); afterMs covers the director's assign pacing. */
async function runAttempt(pool: RelayOriginPool, afterMs = 10): Promise<void> {
  let settled = false
  const attempt = pool.recoveryAttemptSettled().then(() => {
    settled = true
  })
  pool.expediteRecovery()
  // Step the clock only until the attempt ends, so a retry it schedules is measured from there.
  for (let ms = 0; !settled && ms <= afterMs; ms++) {
    await vi.advanceTimersByTimeAsync(ms === 0 ? 0 : 1)
  }
  await attempt
}

function countingDirector(
  answer: () => Response = () => Response.json({ ...ASSIGNMENT, assignmentEpoch: 2 })
): { director: typeof fetch; assigns: () => number } {
  let assigns = 0
  return {
    director: async () => {
      assigns++
      return answer()
    },
    assigns: () => assigns
  }
}

function waitMs(pool: RelayOriginPool): number | null {
  const at = pool.recoveryRetryAt
  return at === null ? null : at - Date.now()
}

function setUp(): void {
  vi.useFakeTimers()
  random = 0.999
  vi.spyOn(console, 'warn').mockImplementation(() => {})
}

function tearDown(): void {
  origins.created.length = 0
  origins.FakeOrigin.openFailure = null
  vi.useRealTimers()
  vi.restoreAllMocks()
}

describe('RelayOriginPool recovery reporting', () => {
  beforeEach(setUp)
  afterEach(tearDown)

  it('reports why the control is down and releases waiters after each recovery attempt', async () => {
    const pool = await openPool()
    const [first] = origins.created
    first.drop(1006)
    // The director names the same cell again and that cell refuses the host.
    origins.FakeOrigin.openFailure = new Error('relay_control_closed_4409')

    expect(pool.isRecovering()).toBe(true)
    expect(pool.controlFailure).toBe('control_closed_1006')
    await runAttempt(pool)

    expect(origins.created).toHaveLength(2)
    expect(pool.isRecovering()).toBe(true)
    expect(pool.controlFailure).toBe('control_closed_4409')
    expect(pool.recoveryRetryAt).not.toBeNull()
    const nextAttempt = pool.recoveryAttemptSettled()
    pool.closeNow()
    await expect(nextAttempt).resolves.toBeUndefined()
    // Closing cancels the scheduled retry rather than leaving its timer behind.
    expect(pool.recoveryRetryAt).toBeNull()
  })

  it('runs a backed-off retry now on request, unless a Retry-After forbids it', async () => {
    let retryAfter: string | null = null
    let assigns = 0
    const pool = await openPool(async () => {
      assigns++
      return new Response(null, {
        status: 503,
        headers: retryAfter ? { 'retry-after': retryAfter } : {}
      })
    })
    origins.created[0].drop(1006)
    await runAttempt(pool)
    expect(pool.recoveryRetryAt).not.toBeNull()

    retryAfter = '60'
    await runAttempt(pool, 6_000)
    expect(assigns).toBe(2)
    // The director now asked for 60 s: Pair must not override it.
    expect(pool.expediteRecovery()).toBe(false)
    expect(assigns).toBe(2)
    pool.closeNow()
  })

  it('keeps a coded close when the retry fails without a code', async () => {
    const pool = await openPool(async () => {
      throw new TypeError('fetch failed')
    })
    origins.created[0].drop(4409)

    await runAttempt(pool)

    expect(pool.isRecovering()).toBe(true)
    expect(pool.controlFailure).toBe('control_closed_4409')
    pool.closeNow()
  })

  it('clears the failure once the control is live again', async () => {
    const pool = await openPool()
    const [first] = origins.created
    first.rebind.mockImplementation(async () => {
      first.live = true
    })
    first.drop(1006)
    expect(pool.controlFailure).toBe('control_closed_1006')

    await runAttempt(pool)

    expect(pool.hasLiveControl()).toBe(true)
    expect(pool.isRecovering()).toBe(false)
    // The recovered drop's code is never reported again.
    first.live = false
    expect(pool.controlFailure).toBeNull()
    pool.closeNow()
  })
})

describe('RelayOriginPool reconnect spreading', () => {
  beforeEach(setUp)
  afterEach(tearDown)

  // random 0.999 puts each wait just under its cap: 3 s abnormal, 10 s drain, 2 s expired token.
  it.each([
    [1006, 2_997],
    [4408, 2_997],
    [4409, 2_997],
    [4503, 9_990],
    [4401, 1_998]
  ])('waits a jittered spread before re-asking the director after close %i', async (code, ms) => {
    const { director, assigns } = countingDirector()
    const pool = await openPool(director)
    origins.created[0].drop(code)

    expect(waitMs(pool)).toBe(ms)
    // Waiting out the spread is still a recovery the coordinator must not rebuild over.
    expect(pool.isRecovering()).toBe(true)
    await vi.advanceTimersByTimeAsync(ms - 1)
    expect(assigns()).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(assigns()).toBe(1)
    pool.closeNow()
  })

  it('spreads the re-assign a drain message starts, though the draining control is still live', async () => {
    const { director, assigns } = countingDirector()
    const pool = await openPool(director)
    const [first] = origins.created
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pool only compares the origin by identity.
    first.options.onDrain(first as never, {
      type: 'drain',
      graceMs: 0,
      recovery: 'resolve-director'
    })

    expect(waitMs(pool)).toBe(9_990)
    await vi.advanceTimersByTimeAsync(9_989)
    expect(assigns()).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(assigns()).toBe(1)
    pool.closeNow()
  })

  it('drops the re-assign when a rebind restored the control during the spread', async () => {
    const { director, assigns } = countingDirector()
    const statuses: string[] = []
    const pool = await openPool(director, { onStatus: (status) => statuses.push(status) })
    const [first] = origins.created
    // A rotation rebind's 4408 reaches the old socket before the new socket's hello-ack.
    first.drop(4408)
    first.live = true

    await vi.advanceTimersByTimeAsync(3_000)

    expect(assigns()).toBe(0)
    expect(pool.isRecovering()).toBe(false)
    expect(pool.controlFailure).toBeNull()
    expect(statuses.at(-1)).toBe('registered')
    pool.closeNow()
  })

  it('drops a scheduled retry when the control came back during the backoff gap', async () => {
    const { director, assigns } = countingDirector(() => new Response(null, { status: 503 }))
    const statuses: string[] = []
    const pool = await openPool(director, { onStatus: (status) => statuses.push(status) })
    const [first] = origins.created
    first.drop(1006)
    await runAttempt(pool)
    expect(assigns()).toBe(1)
    expect(pool.recoveryRetryAt).not.toBeNull()

    // A failover resumed the control before the retry fired.
    first.live = true
    await vi.advanceTimersByTimeAsync(10_000)

    expect(assigns()).toBe(1)
    expect(pool.isRecovering()).toBe(false)
    expect(statuses.at(-1)).toBe('registered')
    pool.closeNow()
  })

  it('starts a fresh 401 streak after the control came back without a re-assign', async () => {
    const { director } = countingDirector(() => new Response(null, { status: 401 }))
    const pool = await openPool(director, { renewAuthorization: async () => true })
    const [first] = origins.created
    first.drop(1006)
    await runAttempt(pool)
    first.live = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pool.hasLiveControl()).toBe(true)

    first.drop(1006)
    await runAttempt(pool, 6_000)
    // The earlier refusal is over: this 401 is the first of a new streak, so renewing may help.
    expect(pool.isRecovering()).toBe(true)
    pool.closeNow()
  })

  it('keeps backing off across short-lived connections, capped, and resets after a stable one', async () => {
    const { director } = countingDirector()
    const pool = await openPool(director)
    const spreads: (number | null)[] = []
    for (let flap = 0; flap < 8; flap++) {
      origins.created.at(-1)!.drop(1006)
      spreads.push(waitMs(pool))
      await runAttempt(pool, 6_000)
      expect(pool.hasLiveControl()).toBe(true)
    }
    expect(spreads).toEqual([2_997, 2_997, 3_996, 7_992, 15_984, 31_968, 59_940, 59_940])

    await vi.advanceTimersByTimeAsync(60_000)
    origins.created.at(-1)!.drop(1006)
    expect(waitMs(pool)).toBe(2_997)
    pool.closeNow()
  })

  it('lets a failing director climb past the flapping cap toward the full backoff', async () => {
    let failing = false
    const { director } = countingDirector(() =>
      failing
        ? new Response(null, { status: 503 })
        : Response.json({ ...ASSIGNMENT, assignmentEpoch: 2 })
    )
    const pool = await openPool(director)
    for (let flap = 0; flap < 8; flap++) {
      origins.created.at(-1)!.drop(1006)
      await runAttempt(pool, 6_000)
    }
    failing = true
    origins.created.at(-1)!.drop(1006)
    // The flapping host's first reconnect stays within a minute...
    expect(waitMs(pool)).toBe(59_940)
    await runAttempt(pool, 6_000)
    // ...but a director failure keeps climbing from there (128 s), not capped at a minute.
    expect(waitMs(pool)).toBe(127_872)
    pool.closeNow()
  })

  it('stops waiting and never re-asks the director once the pool closes mid-spread', async () => {
    const { director, assigns } = countingDirector()
    const pool = await openPool(director)
    origins.created[0].drop(1006)
    const attempt = pool.recoveryAttemptSettled()

    pool.closeNow()
    await attempt
    await vi.advanceTimersByTimeAsync(10_000)

    expect(assigns()).toBe(0)
    expect(pool.recoveryRetryAt).toBeNull()
  })

  it('spreads a data-path recovery, re-asking although its control is live', async () => {
    const { director, assigns } = countingDirector()
    const pool = await openPool(director)
    const [first] = origins.created
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pool only compares the origin by identity.
    first.options.onDataPathUnhealthy(first as never)

    expect(waitMs(pool)).toBe(2_997)
    await vi.advanceTimersByTimeAsync(2_997)
    expect(assigns()).toBe(1)
    pool.closeNow()
  })

  it('jitters on top of a director Retry-After instead of retrying every host at once', async () => {
    const { director } = countingDirector(
      () => new Response(null, { status: 503, headers: { 'retry-after': '5' } })
    )
    const pool = await openPool(director)
    origins.created[0].drop(1006)
    await runAttempt(pool)

    expect(waitMs(pool)).toBe(5_000 + 2_997)
    pool.closeNow()
  })

  it('refreshes the relay token after a 4401 and backs off while the refresh fails', async () => {
    const { director, assigns } = countingDirector()
    const renewAuthorization = vi.fn(async () => false)
    const pool = await openPool(director, { renewAuthorization })
    origins.created[0].drop(4401)
    await runAttempt(pool)

    expect(renewAuthorization).toHaveBeenCalledTimes(1)
    expect(assigns()).toBe(0)
    expect(pool.isRecovering()).toBe(true)
    expect(pool.recoveryRetryAt).not.toBeNull()

    renewAuthorization.mockResolvedValue(true)
    await runAttempt(pool)
    expect(renewAuthorization).toHaveBeenCalledTimes(2)
    expect(assigns()).toBe(1)
    expect(pool.hasLiveControl()).toBe(true)
    pool.closeNow()
  })

  it('refreshes the relay token before retrying a director 401, keeping the recovery trusted', async () => {
    let status = 401
    const { director, assigns } = countingDirector(() =>
      status === 401
        ? new Response(null, { status })
        : Response.json({ ...ASSIGNMENT, assignmentEpoch: 2 })
    )
    const renewAuthorization = vi.fn(async () => true)
    const pool = await openPool(director, { renewAuthorization })
    origins.created[0].drop(1006)
    await runAttempt(pool)

    expect(assigns()).toBe(1)
    expect(renewAuthorization).not.toHaveBeenCalled()
    expect(pool.isRecovering()).toBe(true)

    status = 200
    await runAttempt(pool, 6_000)
    expect(renewAuthorization).toHaveBeenCalledTimes(1)
    expect(assigns()).toBe(2)
    expect(pool.hasLiveControl()).toBe(true)
    pool.closeNow()
  })

  it('gives up trusting the pool when the director refuses a freshly renewed token too', async () => {
    const { director, assigns } = countingDirector(() => new Response(null, { status: 401 }))
    const renewAuthorization = vi.fn(async () => true)
    const pool = await openPool(director, { renewAuthorization })
    origins.created[0].drop(1006)
    await runAttempt(pool)
    expect(pool.isRecovering()).toBe(true)

    await runAttempt(pool, 6_000)
    expect(renewAuthorization).toHaveBeenCalledTimes(1)
    expect(assigns()).toBe(2)
    // The coordinator rebuilds instead of the pool renewing and re-asking on every step.
    expect(pool.isRecovering()).toBe(false)
    pool.closeNow()
  })

  it('skips the forced renewal when the renewal timer already delivered a new token', async () => {
    const { director, assigns } = countingDirector()
    const renewAuthorization = vi.fn(async () => true)
    const pool = await openPool(director, { renewAuthorization })
    origins.created[0].drop(4401)
    pool.refreshAuthorization('relay-jwt-2')
    await runAttempt(pool)

    expect(renewAuthorization).not.toHaveBeenCalled()
    expect(assigns()).toBe(1)
    pool.closeNow()
  })

  it('dials the alternate path later only once the recovery is degraded', async () => {
    const pool = await openPool(async () =>
      Response.json({ ...ASSIGNMENT, cellUrl: 'https://other.example.test', assignmentEpoch: 2 })
    )
    await vi.advanceTimersByTimeAsync(60_000)
    origins.created[0].drop(1006)
    await runAttempt(pool)
    // A stable connection's first reconnect onto a new cell races at the healthy stagger.
    expect(origins.created[1].openedWith).toEqual({ degraded: false })

    // The same cell again: its rebind fails, so the fallback fresh connect is degraded.
    const sameCell = await openPool()
    await vi.advanceTimersByTimeAsync(60_000)
    const [first] = origins.created.slice(-1)
    first.drop(1006)
    await runAttempt(sameCell, 6_000)
    expect(origins.created.at(-1)!.openedWith).toEqual({ degraded: true })
    pool.closeNow()
    sameCell.closeNow()
  })
})
