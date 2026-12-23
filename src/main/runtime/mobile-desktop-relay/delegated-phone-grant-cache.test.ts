import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import {
  DELEGATED_MOBILE_DEVICE_SYNC_METHOD,
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY,
  DelegatedMobileDeviceSyncParamsSchema,
  type DelegatedPhone
} from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { PAIRING_OFFER_VERSION } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  DelegatedPhoneGrantCache,
  UnreadableRelayedDevicesError
} from './delegated-phone-grant-cache'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { RelayedPhoneServers } from './relayed-phone-servers'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => removeTreeSync(dir)))

const host: MobileDesktopRelayHost = {
  environmentId: 'server',
  fence: 'fence',
  pairing: {
    v: PAIRING_OFFER_VERSION,
    endpoint: 'ws://127.0.0.1:1',
    deviceToken: 't',
    publicKeyB64: 'k'
  }
}
const kept = { phoneKey: 'kept', name: 'Kept' }
const unpaired = { phoneKey: 'unpaired', name: 'Unpaired' }
const answer = (result: unknown): RuntimeRpcResponse<unknown> => ({
  id: 'reply',
  ok: true,
  result,
  _meta: { runtimeId: 'server-runtime' }
})

/** A desktop relaying to one server; each `launch` is a fresh process over the same user data. */
function relayingDesktop() {
  const userData = mkdtempSync(join(tmpdir(), 'orca-relayed-phones-'))
  dirs.push(userData)
  const synced: string[][] = []
  let phones: DelegatedPhone[] | null = [kept, unpaired]
  let holdSyncs: Promise<void> | null = null
  let refusals = 0
  const launch = () => {
    let contact: Parameters<MobileDesktopRelayHosts['onStatusChanged']>[0] = () => {}
    const hosts: MobileDesktopRelayHosts = {
      list: () => ({
        environments: [],
        statusByEnvironmentId: new Map(),
        sshTargetLabels: new Map(),
        sshConnectionStates: new Map()
      }),
      resolve: async () => host,
      call: async (_host, method, params) => {
        if (method === 'status.get') {
          return answer({ capabilities: [DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY] })
        }
        expect(method).toBe(DELEGATED_MOBILE_DEVICE_SYNC_METHOD)
        const sent = DelegatedMobileDeviceSyncParamsSchema.parse(params).phones
        synced.push(sent.map((phone) => phone.phoneKey))
        await holdSyncs
        if (refusals > 0) {
          refusals -= 1
          return {
            id: 'reply',
            ok: false,
            error: { code: 'internal_error', message: 'delegated_device_revoke_failed' },
            _meta: { runtimeId: 'server-runtime' }
          }
        }
        return answer({ devices: [] })
      },
      hostsBrowserPage: () => false,
      onEnvironmentRetired: () => () => {},
      onStatusChanged: (listener) => {
        contact = listener
        return () => {}
      },
      watchChanges: () => ({ close: () => {}, current: () => false })
    }
    const cache = new DelegatedPhoneGrantCache(
      hosts,
      () => phones,
      new RelayedPhoneServers(userData)
    )
    return {
      cache,
      contact: (inContact: boolean) => contact({ environmentId: 'server', inContact })
    }
  }
  return {
    synced,
    launch,
    setPhones: (next: DelegatedPhone[] | null) => {
      phones = next
    },
    refuseSyncs: (count: number) => {
      refusals = count
    },
    holdSyncs: () => {
      let release = (): void => {}
      holdSyncs = new Promise((resolve) => {
        release = resolve
      })
      return () => {
        holdSyncs = null
        release()
      }
    }
  }
}

describe('DelegatedPhoneGrantCache revocation reach', () => {
  it('sends a phone dropped while the server was unreachable once it is back, across a restart', async () => {
    const desktop = relayingDesktop()
    const first = desktop.launch()
    // Never held this desktop's phones: first contact sends nothing (the relayed request below is first).
    first.contact(true)
    await first.cache.get(host, 'kept')
    expect(desktop.synced).toEqual([['kept', 'unpaired']])

    first.contact(false)
    desktop.setPhones([kept])
    first.cache.phonesChanged()

    const second = desktop.launch()
    second.contact(true)
    await vi.waitFor(() => expect(desktop.synced).toEqual([['kept', 'unpaired'], ['kept']]))

    // Contact flaps and added phones send nothing; the next drop is the next sync.
    second.contact(false)
    second.contact(true)
    desktop.setPhones([kept, { phoneKey: 'added', name: 'Added' }])
    second.cache.phonesChanged()
    desktop.setPhones([])
    second.cache.phonesChanged()
    await vi.waitFor(() => expect(desktop.synced).toEqual([['kept', 'unpaired'], ['kept'], []]))
  })

  it('sends a dropped phone again when the server refused it yet stayed in contact', async () => {
    const desktop = relayingDesktop()
    const { cache, contact } = desktop.launch()
    contact(true)
    await cache.get(host, 'kept')
    vi.useFakeTimers()
    try {
      // The server could not save the revocation: it stays in contact, so no return follows.
      desktop.refuseSyncs(2)
      desktop.setPhones([kept])
      cache.phonesChanged()
      await vi.advanceTimersByTimeAsync(0)
      expect(desktop.synced).toEqual([['kept', 'unpaired'], ['kept']])
      await vi.advanceTimersByTimeAsync(2_000)
      expect(desktop.synced).toEqual([['kept', 'unpaired'], ['kept'], ['kept']])
      await vi.advanceTimersByTimeAsync(4_000)
      expect(desktop.synced).toEqual([['kept', 'unpaired'], ['kept'], ['kept'], ['kept']])
      // Accepted: nothing more is sent.
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(desktop.synced).toHaveLength(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends a phone dropped while the previous removal is still on its way', async () => {
    const desktop = relayingDesktop()
    const first = desktop.launch()
    first.contact(true)
    desktop.setPhones([kept, unpaired, { phoneKey: 'third', name: 'Third' }])
    await first.cache.get(host, 'kept')
    const release = desktop.holdSyncs()
    desktop.setPhones([kept, unpaired])
    first.cache.phonesChanged()
    await vi.waitFor(() => expect(desktop.synced).toHaveLength(2))
    desktop.setPhones([kept])
    first.cache.phonesChanged()
    release()
    await vi.waitFor(() =>
      expect(desktop.synced).toEqual([
        ['kept', 'unpaired', 'third'],
        ['kept', 'unpaired'],
        ['kept']
      ])
    )
  })

  it('refuses with the phone’s text when this desktop cannot read its own device list', async () => {
    const desktop = relayingDesktop()
    desktop.setPhones(null)
    const refused = desktop.launch().cache.get(host, 'kept')
    await expect(refused).rejects.toThrow(
      /^This computer cannot read its paired phones right now\.$/
    )
    // Its type is what lets an open reword it for a desktop client.
    await expect(refused).rejects.toBeInstanceOf(UnreadableRelayedDevicesError)
  })

  it('never sends an unreadable phone list as empty, and checks once it is readable', async () => {
    const desktop = relayingDesktop()
    await desktop.launch().cache.get(host, 'kept')
    desktop.setPhones(null)
    const second = desktop.launch()
    second.contact(true)
    second.cache.phonesChanged()

    desktop.setPhones([kept])
    second.cache.phonesChanged()
    await vi.waitFor(() => expect(desktop.synced).toEqual([['kept', 'unpaired'], ['kept']]))
  })
})
