// A removed server's pairing is the only thing that can still drop the phones relayed to it, so it
// must reach that server once, survive a restart until then, and never outlive its purpose.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  DELEGATED_MOBILE_DEVICE_SYNC_METHOD,
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY
} from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  createRemovedServerPhoneRevocations,
  REMOVED_SERVER_REVOCATION_LIFETIME_MS
} from './removed-server-phone-revocations'

// File reads and writes stay real; only the retry backoff is driven.
const BACKOFF_ONLY = { toFake: ['setTimeout', 'clearTimeout'] } satisfies Parameters<
  typeof vi.useFakeTimers
>[0]
const afterBackoff = (check: () => void): Promise<void> =>
  vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(1_000)
    check()
  })
const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  dirs.splice(0).forEach((dir) => removeTreeSync(dir))
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its id and preferred endpoint are read.
const removedServer = {
  id: 'build-box',
  name: 'Build box',
  endpoints: [
    {
      id: 'ws',
      kind: 'websocket',
      label: 'WebSocket',
      endpoint: 'ws://127.0.0.1:1',
      deviceToken: 'hub-token',
      publicKeyB64: 'build-box-key'
    }
  ],
  preferredEndpointId: 'ws'
} as KnownRuntimeEnvironment

const answer = (result: unknown): RuntimeRpcResponse<unknown> => ({
  id: 'reply',
  ok: true,
  result,
  _meta: { runtimeId: 'server-runtime' }
})

type HubState = {
  reach: 'up' | 'down' | 'unpaired'
  savedAgain: boolean
  now: number
  rosters: unknown[]
  dials: number
  /** Runs while the server answers its status. */
  duringStatus: () => void
}

/** A hub whose removed server answers through `reach`; each `launch` is a restart on the same data. */
function hub(options: { holdsPhones?: boolean } = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'orca-removed-server-'))
  dirs.push(userData)
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  if (options.holdsPhones !== false) {
    writeFileSync(join(userData, 'relayed-phone-servers.json'), JSON.stringify([removedServer.id]))
  }
  const state: HubState = {
    reach: 'up',
    savedAgain: false,
    now: 1_000,
    rosters: [],
    dials: 0,
    duringStatus: () => {}
  }
  const launch = () =>
    createRemovedServerPhoneRevocations({
      userDataPath: userData,
      isHostSaved: async (key) => state.savedAgain && key === 'build-box-key',
      now: () => state.now,
      call: async (pairing, method, params) => {
        state.dials += 1
        expect(pairing).toMatchObject({ deviceToken: 'hub-token', publicKeyB64: 'build-box-key' })
        if (state.reach === 'down') {
          throw new RemoteRuntimeClientError('remote_runtime_unavailable', 'offline')
        }
        if (state.reach === 'unpaired') {
          throw new RemoteRuntimeClientError('unauthorized', 'Pair this client again.')
        }
        if (method === 'status.get') {
          state.duringStatus()
          return answer({ capabilities: [DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY] })
        }
        expect(method).toBe(DELEGATED_MOBILE_DEVICE_SYNC_METHOD)
        state.rosters.push(params)
        return answer({ devices: [] })
      }
    })
  const kept = (): string[] =>
    JSON.parse(readFileSync(join(userData, 'relayed-phone-revocations.json'), 'utf8')).map(
      (entry: { environmentId: string }) => entry.environmentId
    )
  return { state, launch, kept, userData }
}

describe('removed server phone revocations', () => {
  it('keeps the pairing across a restart until the server is back, then drops its phones once', async () => {
    vi.useFakeTimers(BACKOFF_ONLY)
    const { state, launch, kept } = hub()
    state.reach = 'down'
    const first = launch()
    await first.add(removedServer)
    await afterBackoff(() => expect(state.dials).toBeGreaterThan(1))
    expect(state.rosters).toEqual([])
    expect(kept()).toEqual(['build-box'])
    first.stop()

    state.reach = 'up'
    const second = launch()
    await afterBackoff(() => expect(kept()).toEqual([]))
    expect(state.rosters).toEqual([{ phones: [] }])
    const dials = state.dials
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(state.dials).toBe(dials)
    second.stop()
  })

  it('never dials a server that held none of its phones', async () => {
    const { state, launch, kept } = hub({ holdsPhones: false })
    const revocations = launch()
    await revocations.add(removedServer)
    await vi.waitFor(() => expect(kept()).toEqual([]))
    expect(state.dials).toBe(0)
    revocations.stop()
  })

  it('keeps the pairing while the record of servers holding phones cannot be read', async () => {
    vi.useFakeTimers(BACKOFF_ONLY)
    const { state, launch, kept, userData } = hub({ holdsPhones: false })
    // Unreadable, not absent: a folder where the record should be.
    const record = join(userData, 'relayed-phone-servers.json')
    mkdirSync(record)
    const revocations = launch()
    await revocations.add(removedServer)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(state.dials).toBe(0)
    expect(kept()).toEqual(['build-box'])

    rmSync(record, { recursive: true })
    writeFileSync(record, JSON.stringify([removedServer.id]))
    await afterBackoff(() => expect(kept()).toEqual([]))
    expect(state.rosters).toEqual([{ phones: [] }])
    revocations.stop()
  })

  it('writes nothing over pairings it could not read yet', async () => {
    vi.useFakeTimers(BACKOFF_ONLY)
    const { state, launch, kept, userData } = hub()
    state.reach = 'down'
    const first = launch()
    await first.add(removedServer)
    first.stop()
    const file = join(userData, 'relayed-phone-revocations.json')
    const earlier = readFileSync(file, 'utf8')
    rmSync(file)
    mkdirSync(file)

    writeFileSync(
      join(userData, 'relayed-phone-servers.json'),
      JSON.stringify([removedServer.id, 'gpu-box'])
    )
    const second = launch()
    const added = second.add({ ...removedServer, id: 'gpu-box' })
    await vi.advanceTimersByTimeAsync(1_000)
    rmSync(file, { recursive: true })
    writeFileSync(file, earlier)
    await afterBackoff(() => expect(kept().toSorted()).toEqual(['build-box', 'gpu-box']))
    await added
    second.stop()
  })

  it('sends no roster to a host saved again while it answered', async () => {
    const { state, launch, kept } = hub()
    state.duringStatus = () => {
      state.savedAgain = true
    }
    const revocations = launch()
    await revocations.add(removedServer)
    await vi.waitFor(() => expect(kept()).toEqual([]))
    expect(state.dials).toBe(1)
    expect(state.rosters).toEqual([])
    revocations.stop()
  })

  it.each([
    ['is saved again, whose own roster covers it', (state) => (state.savedAgain = true)],
    ['revoked the pairing itself', (state) => (state.reach = 'unpaired')],
    [
      'stayed away past the lifetime',
      (state) => (state.now += REMOVED_SERVER_REVOCATION_LIFETIME_MS + 1)
    ]
  ] satisfies [string, (state: HubState) => unknown][])(
    'forgets the pairing, sending no roster, when the server %s',
    async (_why, change) => {
      vi.useFakeTimers(BACKOFF_ONLY)
      const { state, launch, kept } = hub()
      state.reach = 'down'
      const revocations = launch()
      await revocations.add(removedServer)
      expect(kept()).toEqual(['build-box'])
      change(state)
      await afterBackoff(() => expect(kept()).toEqual([]))
      expect(state.rosters).toEqual([])
      revocations.stop()
    }
  )
})
