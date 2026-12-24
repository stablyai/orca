// Unanswered shared-agent accepts back off (5 -> 15 -> 30 -> 60 min, capped at 60 min) through the
// real SharedBotHosts + read pace + offer-wait wiring, resetting on reconnect, share change, or manual accept.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sealBotTeamShareOffer } from '../../../shared/bots/bot-team-share-seal'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { SharedBotHosts } from './shared-bot-hosts'
import type { MineShare } from './shared-bot-pairing'
import type { SharedBotsCloud } from './shared-bots-cloud'

const MIN = 60 * 1000
const POLL_MS = 30 * 1000
const dirs: string[] = []
const services: SharedBotHosts[] = []

afterEach(async () => {
  for (const service of services.splice(0)) {
    service.stop()
    await service.flushed()
  }
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function keyB64(): string {
  return Buffer.from(nacl.box.keyPair().publicKey).toString('base64')
}

function makeShare(overrides: Partial<MineShare> = {}): MineShare {
  return {
    shareId: 'share-alpha',
    botId: 'agent-alpha',
    botName: 'Atlas',
    ownerName: 'Sam Rivera',
    hostOnline: true,
    state: 'needs-accept',
    held: [],
    ...overrides
  }
}

function setup(initial: MineShare = makeShare()) {
  const dir = mkdtempSync(join(tmpdir(), 'shared-agent-backoff-'))
  dirs.push(dir)
  let current: MineShare = initial
  const acceptTimes: number[] = []
  const cloud: SharedBotsCloud = {
    mine: async () => ({ ok: true, value: { v: 1, shares: [current] } }),
    accept: async () => {
      acceptTimes.push(Date.now())
      return { ok: true, value: { status: 'queued' } }
    },
    decline: async () => ({ ok: true, value: { status: 'declined' } }),
    hold: async () => ({ ok: true, value: { status: 'held' } })
  }
  const service = new SharedBotHosts({
    userDataPath: dir,
    account: () => 'acct-grantee',
    cloud: () => cloud,
    publish: () => {},
    now: () => Date.now()
  })
  services.push(service)
  return {
    service,
    acceptTimes,
    setShare: (next: MineShare) => {
      current = next
    }
  }
}

/** Advances past one expected backoff delay from the last accept and checks it does not fire early. */
async function expectNextAcceptAfter(acceptTimes: number[], delayMs: number): Promise<void> {
  const beforeCount = acceptTimes.length
  const lastAt = acceptTimes.at(-1)!
  const untilJustBefore = lastAt + delayMs - 1_000 - Date.now()
  if (untilJustBefore > 0) {
    await vi.advanceTimersByTimeAsync(untilJustBefore)
  }
  expect(acceptTimes).toHaveLength(beforeCount)

  await vi.advanceTimersByTimeAsync(POLL_MS + 1_000)
  expect(acceptTimes).toHaveLength(beforeCount + 1)
  const gap = acceptTimes.at(-1)! - lastAt
  expect(gap).toBeGreaterThanOrEqual(delayMs)
  expect(gap).toBeLessThan(delayMs + POLL_MS)
}

/** Reaches the 60-min backoff cap (4 unanswered accepts: initial + 5m + 15m + 30m). */
async function reachCap(service: SharedBotHosts, acceptTimes: number[]): Promise<void> {
  await service.refresh()
  expect(acceptTimes).toHaveLength(0)
  await service.accept('share-alpha')
  await vi.advanceTimersByTimeAsync(0)
  expect(acceptTimes).toHaveLength(1)

  await expectNextAcceptAfter(acceptTimes, 5 * MIN)
  await expectNextAcceptAfter(acceptTimes, 15 * MIN)
  await expectNextAcceptAfter(acceptTimes, 30 * MIN)
}

describe('shared agent accept retry backoff', () => {
  it('accepts immediately first, backs off 5 -> 15 -> 30 -> 60 min, and keeps retrying at 60 min', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const { service, acceptTimes } = setup()

    await service.refresh()
    expect(acceptTimes).toEqual([])

    expect(await service.accept('share-alpha')).toBe(true)
    expect(acceptTimes).toEqual([0])
    await vi.advanceTimersByTimeAsync(0)
    expect(acceptTimes).toEqual([0])

    await expectNextAcceptAfter(acceptTimes, 5 * MIN)
    await expectNextAcceptAfter(acceptTimes, 15 * MIN)
    await expectNextAcceptAfter(acceptTimes, 30 * MIN)
    await expectNextAcceptAfter(acceptTimes, 60 * MIN)
    // Capped at 60 min, never permanently gives up.
    await expectNextAcceptAfter(acceptTimes, 60 * MIN)
  })

  it('resets backoff to 5 min when the owner goes offline and comes back online', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const { service, acceptTimes, setShare } = setup()

    await reachCap(service, acceptTimes)

    // Owner goes offline for 6 min: no accept while offline.
    setShare(makeShare({ hostOnline: false }))
    await vi.advanceTimersByTimeAsync(6 * MIN)
    expect(acceptTimes).toHaveLength(4)

    // Owner comes back online: retries on the next poll (well before 60 min), then 5 -> 15 min.
    setShare(makeShare({ hostOnline: true }))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(acceptTimes).toHaveLength(5)

    await expectNextAcceptAfter(acceptTimes, 5 * MIN)
    await expectNextAcceptAfter(acceptTimes, 15 * MIN)
  })

  it('resets backoff when the share changes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const initialKey = keyB64()
    const nextKey = keyB64()
    const { service, acceptTimes, setShare } = setup(makeShare({ hostKey: initialKey }))

    await reachCap(service, acceptTimes)

    // 6 min after the 4th accept (far short of 60 min), the share's host key changes.
    await vi.advanceTimersByTimeAsync(6 * MIN)
    expect(acceptTimes).toHaveLength(4)
    setShare(makeShare({ hostKey: nextKey }))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(acceptTimes).toHaveLength(5)

    // Next retry starts back at 5 min.
    await expectNextAcceptAfter(acceptTimes, 5 * MIN)
  })

  it('resets backoff when accepted again by hand', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const { service, acceptTimes } = setup()

    await reachCap(service, acceptTimes)

    // 6 min after the 4th accept (far short of 60 min), the user accepts again by hand.
    await vi.advanceTimersByTimeAsync(6 * MIN)
    expect(acceptTimes).toHaveLength(4)
    expect(await service.accept('share-alpha')).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(acceptTimes).toHaveLength(5)

    // Next retry starts back at 5 min.
    await expectNextAcceptAfter(acceptTimes, 5 * MIN)
  })

  it('stops accept retries once a valid offer arrives', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const { service, acceptTimes, setShare } = setup()

    await service.refresh()
    await service.accept('share-alpha')
    await vi.advanceTimersByTimeAsync(0)
    await expectNextAcceptAfter(acceptTimes, 5 * MIN)

    const entry = service.store.get('share-alpha')!
    const hostKey = keyB64()
    const sealedOffer = sealBotTeamShareOffer(NODE_PAIRED_E2EE_PRIMITIVES, {
      sealKey: entry.sealKey.publicKeyB64,
      offer: {
        v: 1,
        relay: {
          v: 1,
          directorUrl: 'https://director.example',
          cellUrl: 'https://cell.example',
          assignmentEpoch: 1,
          relayHostId: 'HostId0123_-xyZ9',
          inviteToken: 't'.repeat(43),
          e2eeFraming: 2,
          inviteExpiresAt: Date.now() + 2 * 60 * MIN
        },
        hostPublicKeyB64: hostKey,
        deviceId: 'device-alpha',
        botId: 'agent-alpha'
      }
    })
    setShare(
      makeShare({
        hostKey,
        offers: [{ devicePublicKey: entry.deviceKey.publicKeyB64, sealedOffer }]
      })
    )

    await vi.advanceTimersByTimeAsync(90 * MIN)
    expect(acceptTimes).toHaveLength(2)
    expect(service.store.get('share-alpha')?.offer?.deviceId).toBe('device-alpha')
  })
})
