// The hello says this machine takes share deliveries, and carries the key held messages are sealed to
// as soon as the RPC server has one, even when the connector said hello before it started (orca serve).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  CONNECTOR_CLOUD_BOT_SHARES_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE
} from '../../shared/connector-cloud-features'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { withTeamSharingOn } from '../bots/team-share/team-sharing-switch.test-fixture'
import { takesSharePhones } from './connector-share-phones'
import { connectorHello, connectorHelloSaid } from './connector-hello'
import { fakeMachine } from './fake-connector-seam.test-fixture'
import { isRecord } from './connector-poll-client.test-fixture'

function helloOf(hostKey: (() => string | null) | null): Record<string, unknown> {
  const machine = fakeMachine(() => null)
  if (hostKey) {
    machine.shareSend = { hostKey, deliver: async () => ({ outcome: 'accepted' }) }
  }
  const { body } = connectorHello(machine, connectorHelloSaid(machine, null))
  return isRecord(body) ? body : {}
}

describe('the hello and held messages', () => {
  withTeamSharingOn()

  it('lists shares.phones only on a desktop where a phone can be let in and cut off', () => {
    const ready = {
      phoneAccess: { renew: vi.fn(), teammates: {}, phones: {} },
      botShareDevices: { getE2EEPublicKey: () => 'key' }
    }
    const lists = (runtime: object, kind: 'desktop' | 'serve' = 'desktop') => {
      const machine = fakeMachine(() => null)
      machine.takesSharePhones = () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: it reads only these two fields.
        takesSharePhones({ ...ready, ...runtime } as unknown as OrcaRuntimeService, kind)
      const { body } = connectorHello(machine, connectorHelloSaid(machine, null))
      return JSON.stringify(body.features).includes('"shares.phones"')
    }
    expect(lists({})).toBe(true)
    expect(lists({}, 'serve')).toBe(false)
    expect(lists({ phoneAccess: null })).toBe(false)
    expect(lists({ botShareDevices: { getE2EEPublicKey: () => null } })).toBe(false)
    vi.stubEnv('ORCA_TEST_TEAM_SHARING', '0')
    expect(lists({})).toBe(false)
  })

  it('lists bots.shares, and a hostKey only once the RPC server has started', async () => {
    const runtime = new OrcaRuntimeService()
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-hello-share-key-'))
    const server = new OrcaRuntimeRpcServer({
      runtime,
      userDataPath,
      enableWebSocket: true,
      wsPort: 0
    })
    let refreshes = 0
    runtime.onBotShareHostKeyReady(() => refreshes++)
    const hostKey = () => runtime.botShareDevices?.getE2EEPublicKey() ?? null
    try {
      const before = helloOf(hostKey)
      expect(before.features).toContain(CONNECTOR_CLOUD_BOT_SHARES_FEATURE)
      expect(before).not.toHaveProperty('hostKey')
      await server.start()
      // The connector's hello-inputs listener fires, so it says hello again now, with the key.
      expect(refreshes).toBe(1)
      expect(helloOf(hostKey).hostKey).toBe(server.getE2EEPublicKey())
      expect(helloOf(null)).not.toHaveProperty('hostKey')
    } finally {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })

  it('advertises item.ask.card only when opted in and itemAnswer is wired, and changes ConnectorHelloSaid live', () => {
    let optedIn = false
    const withoutHandler = fakeMachine(() => null)
    withoutHandler.itemAskCardsEnabled = () => true
    const withoutSaid = connectorHelloSaid(withoutHandler, null)
    expect(withoutSaid.itemAskCard).toBe(false)
    const { body: withoutBody } = connectorHello(withoutHandler, withoutSaid)
    expect(withoutBody.features).not.toContain(CONNECTOR_ITEM_ASK_CARD_FEATURE)

    // Default OFF: even with itemAnswer wired, item.ask.card stays omitted until opted in.
    const machine = fakeMachine(() => null)
    machine.itemAnswer = async () => ({ outcome: 'accepted' })
    machine.itemAskCardsEnabled = () => optedIn
    const offSaid = connectorHelloSaid(machine, null)
    expect(offSaid.itemAskCard).toBe(false)
    const { body: offBody } = connectorHello(machine, offSaid)
    expect(offBody.features).not.toContain(CONNECTOR_ITEM_ASK_CARD_FEATURE)
    expect(offBody.features).toContain(CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE)

    // Toggle OFF -> ON: ConnectorHelloSaid changes so helloIfOwed triggers a live PUT /hello.
    optedIn = true
    const onSaid = connectorHelloSaid(machine, null)
    expect(onSaid.itemAskCard).toBe(true)
    expect(JSON.stringify(onSaid)).not.toBe(JSON.stringify(offSaid))
    const { body: onBody } = connectorHello(machine, onSaid)
    expect(onBody.features).toContain(CONNECTOR_ITEM_ASK_CARD_FEATURE)

    // Toggle ON -> OFF: ConnectorHelloSaid changes back and stops advertising item.ask.card.
    optedIn = false
    const backOffSaid = connectorHelloSaid(machine, null)
    expect(backOffSaid.itemAskCard).toBe(false)
    expect(JSON.stringify(backOffSaid)).toBe(JSON.stringify(offSaid))
    const { body: backOffBody } = connectorHello(machine, backOffSaid)
    expect(backOffBody.features).not.toContain(CONNECTOR_ITEM_ASK_CARD_FEATURE)
  })
})
