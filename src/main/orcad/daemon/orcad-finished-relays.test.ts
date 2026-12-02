import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ProviderRelayListResult } from '../../daemon/protocol/daemon-provider-relay-protocol'
import {
  disconnectDaemon,
  replaceDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { createRelayCensusDaemon } from './orcad-relay-census.test-fixture'
import { collectOrcadTerminalCensus } from '../diagnostics/orcad-terminal-census'
import { retireOrcadDaemonIfIdle } from './orcad-daemon-retirement'
import { countOutstandingOrcadRelays } from './orcad-finished-relays'
import { ProviderRelay } from '../../daemon/provider-relay/provider-relay'

describe.skipIf(process.platform === 'win32')('finished kept relays', () => {
  let fixture: Awaited<ReturnType<typeof createRelayCensusDaemon>>
  let daemon: Awaited<ReturnType<typeof fixture.start>>
  const listing = () => daemon.client.request<ProviderRelayListResult>('relayList', {})

  beforeEach(async () => {
    fixture = await createRelayCensusDaemon()
    onTestFinished(fixture.remove)
    daemon = await fixture.start()
    replaceDaemonProvider(daemon.adapter)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await disconnectDaemon()
  })

  it('keeps a relay while it drains or is attached, then reclaims it before atomic retirement', async () => {
    const relay = await daemon.spawn('finished')
    relay.exit()
    expect((await listing()).relays[0]).toMatchObject({ relayId: relay.relayId, exit: { code: 0 } })
    expect((await listing()).relays[0].outputEnded).toBeUndefined()
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({
      retirement: 'live',
      liveSessions: 1
    })

    relay.endOutput()
    await expect.poll(async () => (await listing()).relays[0].outputEnded).toBe(true)
    // Seed the uncommon retained row by deferring ordinary release until after attach and detach.
    const release = vi.spyOn(ProviderRelay.prototype, 'finished', 'get').mockReturnValue(false)
    await daemon.client.request('relayAttach', { relayId: relay.relayId, fromSeq: 0 })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({
      retirement: 'live',
      liveSessions: 1
    })
    await daemon.client.request('relayDetach', { relayId: relay.relayId })
    release.mockRestore()
    const ended = await listing()
    expect(ended.relays).toMatchObject([
      { relayId: relay.relayId, outputEnded: true, exitDelivered: true }
    ])
    await expect(
      daemon.client.request('relayClose', { relayId: relay.relayId, finishedOn: 'another-start' })
    ).resolves.toEqual({ closed: false })
    expect(countOutstandingOrcadRelays(ended)).toBe(0)
    expect(countOutstandingOrcadRelays({ ...ended, closesFinishedRelays: undefined })).toBe(1)
    expect(
      countOutstandingOrcadRelays({ ...ended, relays: [{ ...ended.relays[0], pendingCount: 1 }] })
    ).toBe(1)
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
      liveSessions: 0,
      liveRelays: 0
    })
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({
      retirement: 'retired',
      liveSessions: 0
    })
  })

  it('preserves unread output and refuses reclamation when close cannot prove tree exit', async () => {
    const unread = await daemon.spawn('unread')
    unread.write('{"method":"fixture"}\n')
    unread.exit()
    unread.endOutput()
    await expect.poll(async () => (await listing()).relays[0].nextSeq).toBe(2)
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({
      retirement: 'live',
      liveSessions: 1
    })
    await expect(listing()).resolves.toMatchObject({
      relays: [{ relayId: unread.relayId, ackedSeq: 0 }]
    })
    await daemon.client.request('relayClose', { relayId: unread.relayId })

    const unproven = await daemon.spawn('unproven', 'unverifiable')
    unproven.exit()
    unproven.endOutput()
    await expect.poll(async () => (await listing()).relays[0].outputEnded).toBe(true)
    const release = vi.spyOn(ProviderRelay.prototype, 'finished', 'get').mockReturnValue(false)
    await daemon.client.request('relayAttach', { relayId: unproven.relayId, fromSeq: 0 })
    await daemon.client.request('relayDetach', { relayId: unproven.relayId })
    release.mockRestore()
    await expect(retireOrcadDaemonIfIdle()).resolves.toMatchObject({ retirement: 'unverifiable' })
    await expect(listing()).resolves.toMatchObject({
      relays: [{ relayId: unproven.relayId, treeCloseUnproven: true }]
    })
    await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({ liveRelays: 1 })
  })
})
