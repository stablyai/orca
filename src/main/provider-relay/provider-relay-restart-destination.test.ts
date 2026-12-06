import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import { KeptProviderRelayUnreachableError, installProviderRelayRoute } from './app-provider-relays'
import { openTestDaemonOwnershipJournal } from './daemon-ownership-journal.test-fixture'
import {
  cleanupEndedUnprovenRuns,
  endedUnprovenRun,
  goneAgent
} from './provider-relay-ended-unproven-run.test-fixture'
import {
  createTestHost,
  routeTestRelayClients,
  spawnTestRelay
} from './provider-relay-host.test-fixture'

let journal: Awaited<ReturnType<typeof openTestDaemonOwnershipJournal>>

beforeEach(async () => {
  journal = await openTestDaemonOwnershipJournal()
  await journal.publish()
})

afterEach(async () => {
  await cleanupEndedUnprovenRuns()
  await journal.remove()
})

/**
 * After an app update: the chat's ended run is proven over on the daemon an older build left
 * running, and its next agent starts under this build's daemon (`current`), another daemon start.
 */
async function updatedApp() {
  const run = await endedUnprovenRun(
    'older',
    goneAgent(),
    undefined,
    undefined,
    PROTOCOL_VERSION - 1
  )
  const current = await createTestHost({
    prefix: 'orca-relay-current-',
    instance: `daemon-start-current-${randomUUID()}`,
    agentPid: goneAgent().pid
  })
  routeTestRelayClients(current.client, [run.client])
  const refused = async (): Promise<void> => {
    await expect(run.launch('spawn')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(current.calls).not.toContain('relaySpawn')
    expect(run.calls).not.toContain('relaySpawn')
  }
  const started = async (): Promise<void> => {
    const launched = await run.launch('spawn')
    expect(launched).toMatchObject({ reattached: false })
    expect(current.calls.filter((call) => call === 'relaySpawn')).toHaveLength(1)
    expect(run.calls).not.toContain('relaySpawn')
    await launched!.managed.close()
  }
  return { run, current, refused, started }
}

const describeUnix = process.platform === 'win32' ? describe.skip : describe

describeUnix('a start admitted by proof asks the daemon it spawns on', () => {
  it('starts under the current daemon when that daemon lists nothing for the chat', async () => {
    const { started } = await updatedApp()
    await started()
  })

  it('starts nothing while the current daemon gives no listing, and starts once it does', async () => {
    const { current, refused, started } = await updatedApp()
    current.setChatListing('unanswered')
    await refused()
    current.setChatListing('answered')
    await started()
  })

  it("starts nothing on a listing under another daemon start's name", async () => {
    const { current, refused, started } = await updatedApp()
    current.setChatListing({ as: 'another-daemon-start' })
    await refused()
    current.setChatListing('answered')
    await started()
  })

  it('starts nothing while no current daemon is reachable, not even an agent of its own', async () => {
    const { run, current, refused } = await updatedApp()
    installProviderRelayRoute({
      appVersion: '1.4.288',
      idleStopMs: () => null,
      current: async () => null,
      all: async () => [run.client]
    })
    // Without the proof this is where the caller would launch the agent itself.
    await refused()
    expect(current.calls).not.toContain('relayList')
  })

  it("starts nothing beside another agent of the chat's that the current daemon runs", async () => {
    const { run, current, refused, started } = await updatedApp()
    const other = await spawnTestRelay(current.host, current.dir, run.chatKey)
    await refused()

    // Held by no app and ended, with nothing left under its pid or group: the chat starts again.
    await current.host.close(other, undefined)
    await started()
  })

  it('leaves a chat whose run its own daemon reports over to that word alone', async () => {
    const { run, current } = await updatedApp()
    // The older daemon proved the close after all, so it lists the relay no more.
    await run.host.dispose()
    const settled = await createTestHost({
      prefix: 'orca-relay-older-settled-',
      instance: run.placement.daemon.instance
    })
    settled.setDaemonProcess(run.daemon)
    settled.setStartedAtMs(run.placement.daemon.startedAtMs)
    routeTestRelayClients(current.client, [settled.client])
    current.setChatListing('unanswered')

    // No proof admitted this start, so the current daemon is asked for no listing: as before.
    const launched = await run.launch('spawn')
    expect(launched).toMatchObject({ reattached: false })
    expect(current.calls.filter((call) => call === 'relaySpawn')).toHaveLength(1)
    await launched!.managed.close()
  })
})
