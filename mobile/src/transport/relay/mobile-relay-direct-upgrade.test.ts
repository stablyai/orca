import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from '../connection/connection-state'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { RpcResponse } from '../rpc/rpc-wire-types'
import type { MobileRelayDirectUpgradeJournal } from './mobile-relay-direct-upgrade-journal'
import { MobileRelayDirectUpgradeController } from './mobile-relay-direct-upgrade-controller'
import { upgradeDirectMobileRelay } from './mobile-relay-direct-upgrade'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo-crypto', () => ({
  getRandomBytes: (n: number) => new Uint8Array(n).fill(7),
  getRandomValues: <T extends Uint8Array>(array: T): T => array.fill(7)
}))
vi.mock('../../host-credentials/pairing-keychain', () => ({}))
vi.mock('../../host-catalog/host-store', () => ({
  RelayRoutingHostRemovedError: class RelayRoutingHostRemovedError extends Error {},
  setRelayRouting: async () => {}
}))
const host: HostProfile = {
  id: 'host-lan',
  name: 'LAN',
  endpoint: 'ws://192.168.1.50:6768',
  deviceToken: 'tok-1',
  publicKeyB64: 'pk-1',
  lastConnected: 100
}
const relay = {
  v: 1 as const,
  directorUrl: 'https://d.test',
  cellUrl: 'https://c.test',
  assignmentEpoch: 1,
  relayHostId: 'relay_host_0001x',
  e2eeFraming: 2 as const
}
const prop = (p: unknown, k: string) =>
  typeof p === 'object' && p !== null && typeof Reflect.get(p, k) === 'string'
    ? String(Reflect.get(p, k))
    : undefined
const ok = (result: unknown): RpcResponse => ({ id: 'r', ok: true, result })
const receipt = (reqId: string) => ({
  v: 1,
  reqId,
  authorizationMode: 'authenticated-direct',
  currentVersion: 1,
  resumeExpiresAt: 1_900_000_000_000
})
function harness(sendRequest: (method: string, params?: unknown) => Promise<RpcResponse>) {
  let state: ConnectionState = 'connected'
  let journal: MobileRelayDirectUpgradeJournal | null = null
  let savedRelay: typeof relay | null = null
  let upgrades = 0
  const listeners = new Set<(next: ConnectionState) => void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub only implements methods used by controller/upgrade
  const client = {
    getState: () => state,
    onStateChange: (l: (n: ConnectionState) => void) => (
      listeners.add(l),
      () => listeners.delete(l)
    ),
    sendRequest
  } as unknown as StableLogicalRpcClient
  const noop = async () => {}
  const controller = new MobileRelayDirectUpgradeController(client, host, {
    upgrade: (c, p) =>
      upgradeDirectMobileRelay({
        client: c,
        host: p,
        dependencies: {
          readJournal: async () => journal,
          writeJournal: async (n) => void (journal = n),
          clearJournal: async () => void (journal = null),
          writeBundle: noop,
          setRelayRouting: async (_id, n) => void (savedRelay = n),
          deleteBundle: noop,
          randomBytes: (n) => new Uint8Array(n).fill(5)
        }
      }),
    onUpgraded: async () => void (upgrades += 1)
  })
  const setState = (n: ConnectionState) => ((state = n), listeners.forEach((l) => l(n)))
  return {
    controller,
    journal: () => journal,
    savedRelay: () => savedRelay,
    upgrades: () => upgrades,
    setState
  }
}
describe('MobileRelayDirectUpgradeController + upgradeDirectMobileRelay', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  it('throttles null-relay polls without writing a journal, retries once after cooldown across inactive blips, and upgrades on app-resume', async () => {
    let relayAvailable = false
    const calls: string[] = []
    const h = harness(async (method, params) => {
      calls.push(method)
      if (method !== 'pairing.getEndpoints') {
        return ok(receipt(prop(params, 'reqId') ?? ''))
      }
      if (!relayAvailable) {
        return ok({ v: 1, relay: null })
      }
      const reqId = prop(params, 'installReqId')
      const installStatus =
        reqId && h.journal()
          ? { v: 1, reqId, state: 'committed', result: receipt(reqId) }
          : undefined
      return ok({ v: 1, relay, ...(installStatus ? { installStatus } : {}) })
    })
    await h.controller.start()
    h.controller.nudge('network-change')
    h.controller.nudge('focus')
    h.controller.setForeground(false, false)
    h.controller.setForeground(true, false)
    expect([calls, h.journal()]).toEqual([['pairing.getEndpoints'], null])
    await vi.advanceTimersByTimeAsync(120_000)
    h.controller.nudge('network-change')
    h.controller.nudge('focus')
    expect([calls.length, vi.getTimerCount()]).toEqual([2, 0])
    relayAvailable = true
    h.controller.nudge('app-resume')
    await vi.advanceTimersByTimeAsync(0)
    expect([h.upgrades(), h.journal(), h.savedRelay(), calls.length]).toEqual([1, null, relay, 5])
    h.controller.stop()
  })
  it('replays mid-flight reconnects and retries transient errors before settling', async () => {
    let attempts = 0
    let release!: () => void
    const blocked = new Promise<void>((r) => void (release = r))
    const h = harness(async () => {
      attempts += 1
      if (attempts === 1) {
        await blocked
      } else if (attempts === 2) {
        throw new Error('timeout')
      }
      return ok({ v: 1, relay: null })
    })
    const started = h.controller.start()
    await vi.advanceTimersByTimeAsync(0)
    h.setState('reconnecting')
    h.setState('connected')
    release()
    await started
    await vi.advanceTimersByTimeAsync(0)
    h.controller.nudge('focus')
    await vi.advanceTimersByTimeAsync(0)
    h.controller.nudge('focus')
    expect(attempts).toBe(3)
    h.controller.stop()
  })
})
