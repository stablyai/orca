import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileSocketWiring } from '../../rpc/mobile/mobile-socket-wiring'
import { RelayControlClosedError } from '../control-channel/relay-control-client'
import type { RelayAssignment } from '../director/relay-http-client'
import type { RelayControlOriginOptions } from './relay-control-origin-options'
import type { RelayOriginPoolOptions } from './relay-origin-pool-options'
import { RelayOriginPool } from './relay-origin-pool'

const origins = vi.hoisted(() => {
  class FakeOrigin {
    static openFailure: Error | null = null
    static beforeOpenAck: (() => void) | null = null
    live = false
    openedWith: { degraded?: boolean } | undefined
    rebind = vi.fn(async (_relayJwt: string, _assignment: RelayAssignment): Promise<void> => {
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
      await Promise.resolve()
      FakeOrigin.beforeOpenAck?.()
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
  origins.FakeOrigin.beforeOpenAck = null
  vi.useRealTimers()
  vi.restoreAllMocks()
}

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
})

// Guards phone sessions: a host that repeats a refused epoch loses its control when the lease ends.
describe('RelayOriginPool renewal refused at its epoch', () => {
  beforeEach(setUp)
  afterEach(tearDown)

  const RENEWAL_AND_RETRY_MS = 70 * 60_000

  function refuseEpochsBelow(epoch: number): void {
    origins.created[0].rebind.mockImplementation(async (_relayJwt, assignment) => {
      if (assignment.assignmentEpoch < epoch) {
        throw new RelayControlClosedError(4409, 'relay_control_closed_4409')
      }
    })
  }

  async function untilAsked(asks: () => number): Promise<void> {
    for (let ms = 0; asks() === 0 && ms < RENEWAL_AND_RETRY_MS; ms += 1_000) {
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(asks()).toBe(1)
  }

  it('renews the same control at the epoch the director has stored', async () => {
    const asks: unknown[] = []
    const pool = await openPool(async (_url, init) => {
      asks.push(JSON.parse(String(init?.body)))
      return Response.json({ ...ASSIGNMENT, assignmentEpoch: 2 })
    })
    refuseEpochsBelow(2)

    await vi.advanceTimersByTimeAsync(RENEWAL_AND_RETRY_MS)

    expect(pool.activeAssignment?.assignmentEpoch).toBe(2)
    expect(origins.created).toHaveLength(1)
    expect(pool.hasLiveControl()).toBe(true)
    // Without regionCorrection the director may move this connected host and raise the epoch again.
    expect(asks).toEqual([
      expect.objectContaining({
        reconnect: true,
        regionCorrection: { v: 1, action: 'issue-window' }
      })
    ])
    pool.closeNow()
  })

  it('uses a newer epoch it already holds while the director is unreachable', async () => {
    const pool = await openPool(async () => {
      throw new Error('director_unreachable')
    })
    refuseEpochsBelow(2)
    pool.applyAssignmentMetadata({ ...ASSIGNMENT, assignmentEpoch: 2 })

    await vi.advanceTimersByTimeAsync(RENEWAL_AND_RETRY_MS)

    expect(pool.activeAssignment?.assignmentEpoch).toBe(2)
    expect(pool.hasLiveControl()).toBe(true)
    pool.closeNow()
  })

  it('keeps the control on a new URL when the relay closes the old one before its ack', async () => {
    const movedUrl = 'https://moved.example.test'
    const pool = await openPool(async () =>
      Response.json({ ...ASSIGNMENT, cellUrl: movedUrl, assignmentEpoch: 2 })
    )
    const [first] = origins.created
    refuseEpochsBelow(2)
    let recoveringAtClose = false
    origins.FakeOrigin.beforeOpenAck = () => {
      first.drop(4408)
      recoveringAtClose = pool.isRecovering()
    }

    await vi.advanceTimersByTimeAsync(RENEWAL_AND_RETRY_MS)

    // Otherwise the coordinator rebuilds the session over this one.
    expect(recoveringAtClose).toBe(true)
    // A recovery started by that close would open a third control over the second.
    expect(origins.created.map((origin) => origin.cellUrl)).toEqual([CELL, movedUrl])
    expect(pool.activeAssignment?.cellUrl).toBe(movedUrl)
    expect(pool.hasLiveControl()).toBe(true)
    expect(pool.controlFailure).toBeNull()
    pool.closeNow()
  })

  it('asks the director again when the epoch it held is refused too', async () => {
    const pool = await openPool(async () => Response.json({ ...ASSIGNMENT, assignmentEpoch: 3 }))
    refuseEpochsBelow(3)
    pool.applyAssignmentMetadata({ ...ASSIGNMENT, assignmentEpoch: 2 })

    await vi.advanceTimersByTimeAsync(RENEWAL_AND_RETRY_MS)

    expect(pool.activeAssignment?.assignmentEpoch).toBe(3)
    pool.closeNow()
  })

  it('recovers when the old control closes and its replacement fails to open', async () => {
    const pool = await openPool(async () =>
      Response.json({ ...ASSIGNMENT, cellUrl: 'https://moved.example.test', assignmentEpoch: 2 })
    )
    const [first] = origins.created
    refuseEpochsBelow(2)
    let recovering: Promise<boolean> | null = null
    origins.FakeOrigin.beforeOpenAck = () => {
      origins.FakeOrigin.beforeOpenAck = null
      first.drop(4408)
      recovering = pool.recoveryAttemptSettled().then(() => pool.isRecovering())
      throw new Error('relay_control_connect_timeout')
    }

    await vi.advanceTimersByTimeAsync(RENEWAL_AND_RETRY_MS)

    expect(await recovering).toBe(true)
    pool.closeNow()
  })

  it('leaves the answer to a recovery that started during the ask', async () => {
    let answer = (_response: Response): void => {}
    const moved = { ...ASSIGNMENT, cellUrl: 'https://moved.example.test', assignmentEpoch: 2 }
    let asks = 0
    const pool = await openPool(() =>
      asks++ === 0
        ? new Promise<Response>((resolve) => {
            answer = resolve
          })
        : Promise.resolve(Response.json(moved))
    )
    refuseEpochsBelow(2)
    await untilAsked(() => asks)
    origins.created[0].drop(4503)
    answer(Response.json(moved))

    await vi.advanceTimersByTimeAsync(30_000)

    // Both would seat a control, the second displacing the first and its phones.
    expect(origins.created.map((origin) => origin.cellUrl)).toEqual([CELL, moved.cellUrl])
    expect(pool.hasLiveControl()).toBe(true)
    pool.closeNow()
  })

  it('leaves a control that a recovery replaced during the ask alone', async () => {
    const moved = { ...ASSIGNMENT, cellUrl: 'https://moved.example.test', assignmentEpoch: 2 }
    const later = { ...ASSIGNMENT, cellUrl: 'https://later.example.test', assignmentEpoch: 3 }
    let answerRecovery = (_response: Response): void => {}
    let asks = 0
    const pool = await openPool(() =>
      asks++ === 0
        ? new Promise<Response>((resolve) => {
            answerRecovery = resolve
          })
        : Promise.resolve(Response.json(later))
    )
    const [first] = origins.created
    refuseEpochsBelow(2)
    for (let ms = 0; first.rebind.mock.calls.length === 0 && ms < RENEWAL_AND_RETRY_MS; ms += 100) {
      await vi.advanceTimersByTimeAsync(100)
    }
    // The refused renewal asks 15 s after its refusal, here behind the recovery's unanswered ask.
    await vi.advanceTimersByTimeAsync(10_000)
    first.drop(1006)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(asks).toBe(1)
    answerRecovery(Response.json(moved))
    await vi.advanceTimersByTimeAsync(3_000)
    expect(asks).toBe(2)

    // Seating the later answer for the replaced control would leave two live ones.
    expect(origins.created.map((origin) => origin.cellUrl)).toEqual([CELL, moved.cellUrl])
    expect(pool.activeAssignment?.cellUrl).toBe(moved.cellUrl)
    expect(pool.hasLiveControl()).toBe(true)
    pool.closeNow()
  })

  it.each([
    ['fails', async () => new Response(null, { status: 503 }), 10],
    ['knows no newer epoch', async () => Response.json(ASSIGNMENT), 8],
    ['never answers', () => new Promise<Response>(() => {}), 1]
  ])(
    'asks seldom while refused and renews once that ends, when the director %s',
    async (_case, answer, most) => {
      let asks = 0
      const pool = await openPool(() => {
        asks++
        return answer()
      })
      const [first] = origins.created
      refuseEpochsBelow(2)
      await untilAsked(() => asks)
      // The shortest jitter gives the most asks.
      random = 0
      await vi.advanceTimersByTimeAsync(36 * 60_000)
      expect(asks).toBeLessThanOrEqual(most)

      let renewed = false
      first.rebind.mockImplementation(async () => {
        renewed = true
      })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(renewed).toBe(true)
      pool.closeNow()
    }
  )
})
