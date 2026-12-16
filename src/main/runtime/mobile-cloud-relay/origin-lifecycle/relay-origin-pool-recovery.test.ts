import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileSocketWiring } from '../../rpc/mobile/mobile-socket-wiring'
import type { RelayAssignment } from '../director/relay-http-client'
import type { RelayControlOriginOptions } from './relay-control-origin-options'
import { RelayOriginPool } from './relay-origin-pool'

const origins = vi.hoisted(() => {
  class FakeOrigin {
    static openFailure: Error | null = null
    live = false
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

    async open(): Promise<void> {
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

const CELL = 'https://cell.example.test'
const ASSIGNMENT: RelayAssignment = { v: 1, cellUrl: CELL, assignmentEpoch: 1, lease: 'lease' }
let hostCount = 0

async function openPool(
  director: typeof fetch = async () => Response.json({ ...ASSIGNMENT, assignmentEpoch: 2 })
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
    // Puts a failed attempt's retry near the 1 s first-retry cap; each test closes the pool first.
    random: () => 0.999,
    now: () => 1_800_000_000_000
  })
  await pool.openInitial(ASSIGNMENT, 'relay-jwt')
  return pool
}

describe('RelayOriginPool recovery reporting', () => {
  afterEach(() => {
    origins.created.length = 0
    origins.FakeOrigin.openFailure = null
  })

  it('reports why the control is down and releases waiters after each recovery attempt', async () => {
    const pool = await openPool()
    const [first] = origins.created
    first.drop(1006)
    // The director names the same cell again and that cell refuses the host.
    origins.FakeOrigin.openFailure = new Error('relay_control_closed_4409')

    expect(pool.isRecovering()).toBe(true)
    expect(pool.controlFailure).toBe('control_closed_1006')
    await pool.recoveryAttemptSettled()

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
    await pool.recoveryAttemptSettled()
    expect(pool.recoveryRetryAt).not.toBeNull()

    retryAfter = '60'
    const expedited = pool.recoveryAttemptSettled()
    expect(pool.expediteRecovery()).toBe(true)
    await expedited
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

    await pool.recoveryAttemptSettled()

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

    await pool.recoveryAttemptSettled()

    expect(pool.hasLiveControl()).toBe(true)
    expect(pool.isRecovering()).toBe(false)
    // The recovered drop's code is never reported again.
    first.live = false
    expect(pool.controlFailure).toBeNull()
    pool.closeNow()
  })
})
