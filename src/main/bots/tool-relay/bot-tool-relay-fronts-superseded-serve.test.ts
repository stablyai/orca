import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import {
  TOOL_RELAY_FRONT_EVENT,
  type ToolRelayFrontEventPayload,
  type ToolRelayFrontKeptRelay,
  type ToolRelayFrontServeResult
} from '../../daemon/protocol/daemon-tool-relay-front-protocol'
import { installProviderRelayRoute } from '../../provider-relay/provider-relay-route'
import { ToolRelayFronts } from './bot-tool-relay-fronts'

type Serve = { resolve: (reply: ToolRelayFrontServeResult) => void; reject: (e: Error) => void }

function daemonWithHeldServes() {
  const serves: Serve[] = []
  const listeners = new Set<(event: unknown) => void>()
  const raw = {
    getDaemonIdentity: () => ({ toolRelayFront: true }),
    ensureConnectedWithin: async () => {},
    onEvent: (listener: (event: unknown) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onDisconnected: () => () => {},
    connectedListeners: { add: () => () => {} },
    request: async (type: string) => {
      expect(type).toBe('toolRelayFrontServe')
      return new Promise((resolve, reject) => serves.push({ resolve, reject }))
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ToolRelayFronts only touches these members of a connected daemon client
  const client = raw as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: 'test',
    idleStopMs: () => null
  })
  const emit = (payload: ToolRelayFrontEventPayload) =>
    listeners.forEach((listener) => listener({ event: TOOL_RELAY_FRONT_EVENT, payload }))
  return { serves, emit }
}

const relay = (relayId: string): ToolRelayFrontKeptRelay => ({
  relayId,
  chatKey: relayId,
  grants: []
})
const reply = (kept: ToolRelayFrontKeptRelay[]): ToolRelayFrontServeResult => ({
  port: 4001,
  daemonInstance: 'start-1',
  kept
})

afterEach(() => {
  installProviderRelayRoute(null)
})

describe('overlapping tool relay front serves', () => {
  it('let an older serve neither revive an ended relay nor undo the newest serve', async () => {
    const { serves, emit } = daemonWithHeldServes()
    const adopted: string[][] = []
    const fronts = new ToolRelayFronts(
      () => {},
      (_client, kept) => adopted.push(kept.map((r) => r.relayId)),
      () => {}
    )
    const first = fronts.serveAll()
    await vi.waitFor(() => expect(serves).toHaveLength(1))
    emit({ keptChanged: true })
    emit({ keptEnded: 'ended' })
    serves[0].resolve(reply([relay('ended'), relay('kept')]))
    await first
    expect(adopted).toEqual([['kept']])

    emit({ keptChanged: true })
    serves[1].reject(new Error('Request timed out'))
    serves[2].resolve(reply([relay('kept')]))
    await vi.waitFor(() => expect(adopted).toEqual([['kept'], ['kept']]))
    // The newest serve stands, so serving again waits on no further request.
    let servedAgain = false
    void fronts.serveAll().then(() => {
      servedAgain = true
    })
    await vi.waitFor(() => expect(servedAgain).toBe(true))
    fronts.close()
  })

  it('reads the host MCP default after toolRelayFrontServe resolves so mid-flight toggles are observed', async () => {
    const { serves } = daemonWithHeldServes()
    let hostMcpDefault = false
    const readHostMcpDefault = vi.fn(async () => hostMcpDefault)
    const adoptedDefaults: boolean[] = []
    const fronts = new ToolRelayFronts(
      () => {},
      (_client, _kept, resolvedDefault) => adoptedDefaults.push(resolvedDefault),
      () => {},
      () => {},
      readHostMcpDefault
    )

    const serving = fronts.serveAll()
    await vi.waitFor(() => expect(serves).toHaveLength(1))
    expect(readHostMcpDefault).not.toHaveBeenCalled()

    // Toggle host default while toolRelayFrontServe is still waiting on the daemon.
    hostMcpDefault = true
    serves[0]!.resolve(reply([relay('kept')]))
    await serving

    expect(readHostMcpDefault).toHaveBeenCalledTimes(1)
    expect(adoptedDefaults).toEqual([true])
    fronts.close()
  })
})
