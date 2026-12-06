import { afterEach, expect, it } from 'vitest'
import { providerDiagnosticOf } from '../../shared/agent-session/failures/agent-session-failure'
import { installProviderRelayRunGate } from './provider-relay-run-liveness'
import { installProviderRelayRecords } from './provider-relay-placed-records'
import { settleEndedKeptProviderRelay } from './provider-relay-ended-settlement'
import { refuseUnprovenUnroutedRun } from './provider-relay-unrouted-gate'

// What a refused start tells the person, decided where each refusal is raised.

const CHAT = 'refused-chat'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a relay still running, never closed or attached here
const RUNNING = { channel: {}, info: { relayId: 'r-1', exit: null } } as never

afterEach(() => {
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
})

async function refusalText(refusing: Promise<unknown>): Promise<string | undefined> {
  return providerDiagnosticOf(
    await refusing.then(
      () => null,
      (error: unknown) => error
    )
  )?.text
}

it('a failed reattach names a newer Orca only when its daemon start still keeps the run', async () => {
  installProviderRelayRunGate(async () => 'kept')
  const settle = (newerRefused: boolean) =>
    settleEndedKeptProviderRelay(CHAT, RUNNING, { newerRefused, connected: false })
  expect(await refusalText(settle(true))).toBe(
    "This chat's agent may still be running under a newer version of Orca, so this version won't start a second one. Update Orca to reconnect to it."
  )
  expect(await refusalText(settle(false))).toBe(
    "Orca can't reach this chat's agent, which may still be running, so it won't start a second one. Send again once Orca reconnects to it."
  )
  // Not kept, only unproven: no newer Orca is known to hold it.
  installProviderRelayRunGate(async () => 'unknown')
  expect(await refusalText(settle(true))).toBe(
    "Orca can't reach this chat's agent, which may still be running, so it won't start a second one. Send again once Orca reconnects to it."
  )
})

it('a start with no route asks the person to wait for the earlier run', async () => {
  installProviderRelayRecords({ get: () => null, list: () => [] })
  installProviderRelayRunGate(async () => 'unknown')
  expect(await refusalText(refuseUnprovenUnroutedRun(CHAT))).toBe(
    "This chat's agent may still be running from an earlier session. Send again once it stops."
  )
})
