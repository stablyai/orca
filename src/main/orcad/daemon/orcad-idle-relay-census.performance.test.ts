import { expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import type { ListSessionsResult } from '../../daemon/protocol/daemon-rpc-contract'
import { DaemonPtyRouter } from '../../daemon/providers/routing/daemon-pty-router'
import {
  disconnectDaemon,
  replaceDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { collectOrcadTerminalCensus } from '../diagnostics/orcad-terminal-census'
import { createRelayCensusDaemon } from './orcad-relay-census.test-fixture'
import { countLiveOrcadDaemonSessions } from './orcad-daemon-retirement'

// #54702: an older generation needing a listing must not make the current generation send relay rows.
it.skipIf(process.platform === 'win32')(
  'keeps scalar census work constant from N to 10N retained relays',
  async () => {
    const currentFixture = await createRelayCensusDaemon()
    const legacyFixture = await createRelayCensusDaemon(PROTOCOL_VERSION - 1)
    const current = await currentFixture.start()
    const legacy = await legacyFixture.start()
    try {
      await legacy.spawn('old-relay')
      replaceDaemonProvider(
        new DaemonPtyRouter({ current: current.adapter, legacy: [legacy.adapter] })
      )
      const currentRequest = current.client.request.bind(current.client)
      const legacyRequest = legacy.client.request.bind(legacy.client)
      const calls: string[] = []
      let rows = 0
      vi.spyOn(current.client, 'request').mockImplementation(
        async (type, payload, timeout, signal) => {
          calls.push(`current ${type}`)
          if (type === 'listSessions') {
            return { sessions: [], liveRelays: rows, outstandingRelays: rows }
          }
          return currentRequest(type, payload, timeout, signal)
        }
      )
      vi.spyOn(legacy.client, 'request').mockImplementation(
        async (type, payload, timeout, signal) => {
          calls.push(`legacy ${type}`)
          if (type === 'listSessions') {
            const reply = await legacyRequest<ListSessionsResult>(type, payload, timeout, signal)
            return { ...reply, outstandingRelays: undefined }
          }
          return legacyRequest(type, payload, timeout, signal)
        }
      )
      const expectedCalls = ['current listSessions', 'legacy listSessions', 'legacy relayList']
      for (rows of [100, 1000]) {
        await expect(countLiveOrcadDaemonSessions()).resolves.toBe(rows + 1)
        expect(calls.splice(0).sort()).toEqual(expectedCalls)
        await expect(collectOrcadTerminalCensus(0)).resolves.toMatchObject({
          liveRelays: rows + 1,
          daemonProtocolVersions: [PROTOCOL_VERSION - 1, PROTOCOL_VERSION]
        })
        expect(calls.splice(0).sort()).toEqual(expectedCalls)
      }
    } finally {
      vi.restoreAllMocks()
      await disconnectDaemon()
      await legacy.stop()
      await current.stop()
      await legacyFixture.remove()
      await currentFixture.remove()
    }
  }
)
