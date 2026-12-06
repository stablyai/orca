import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import {
  KeptProviderRelayUnreachableError,
  launchRelayedProviderProcess,
  providerRelayRunLiveness
} from './app-provider-relays'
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
import { installProviderRelayRecords } from './provider-relay-placed-records'

let journal: Awaited<ReturnType<typeof openTestDaemonOwnershipJournal>>

beforeEach(async () => {
  journal = await openTestDaemonOwnershipJournal()
})

afterEach(async () => {
  await cleanupEndedUnprovenRuns()
  await journal.remove()
})

type Run = Awaited<ReturnType<typeof endedUnprovenRun>>

/** A daemon start proven to launch agents as groups it owns, with the chat's ended run on it. */
async function provenRun(name: string): Promise<Run> {
  await journal.publish()
  return endedUnprovenRun(name, goneAgent())
}

/**
 * The chat's start, with `during` run while the spawn is prepared: after the ask about the old
 * run was answered and before anything is sent to the daemon. `prepared: null` is a preparation
 * that found the daemon can't relay this start, where the caller launches the agent itself.
 */
function startPreparedBy(
  run: Run,
  during: () => void | Promise<void>,
  prepared: 'spawn' | null = 'spawn'
) {
  return launchRelayedProviderProcess(
    { command: '/usr/bin/claude', args: [], cwd: run.dir },
    {
      chatKey: run.chatKey,
      markers: { agent: 'claude-code', markers: [] },
      only: 'spawn',
      beforeSpawn: async (spec) => {
        await during()
        return prepared === null ? null : spec
      }
    }
  )
}

const spawnsOn = (daemon: { calls: string[] }): number =>
  daemon.calls.filter((call) => call === 'relaySpawn').length

async function started(run: Run, launching = run.launch('spawn')): Promise<void> {
  const launched = await launching
  expect(launched).toMatchObject({ reattached: false })
  expect(spawnsOn(run)).toBe(1)
  await launched!.managed.close()
}

/** Refused as a kept agent that can't be reached: the caller starts nothing of its own either. */
async function refused(run: Run, launching = run.launch('spawn')): Promise<void> {
  await expect(launching).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(spawnsOn(run)).toBe(0)
}

/** The daemon dropped the ended run after all: a later close proved its tree closed. */
async function daemonDropsEndedRun(run: Run): Promise<void> {
  run.proveCloses()
  await run.host.close(run.relayId, undefined)
  expect(run.host.list([run.relayId]).relays).toEqual([])
}

/** The chat's record, as a start admitted on proof left it. */
function markAdmittedOnProof(run: Run): void {
  run.record.lastRunPlacement = { ...run.placement, restartByProof: true }
}

const describeUnix = process.platform === 'win32' ? describe.skip : describe

describeUnix('a start admitted on proof', () => {
  it('spawns under the daemon start that gave the proof, and the chat record says so', async () => {
    const run = await provenRun('same-start')
    await started(run)
    expect(run.record.lastRunPlacement).toMatchObject({
      relayId: run.relayId,
      restartByProof: true
    })
  })

  it.each([
    ['is no longer verified', (run: Run) => run.setIdentityLost(true)],
    ['answers as another daemon start', (run: Run) => run.setInstance('another-daemon-start')],
    ['answers as a later start of the daemon', (run: Run) => run.setStartedAtMs(1)]
  ])('starts nothing when its daemon %s once the spawn is prepared', async (_name, change) => {
    const run = await provenRun('identity')
    await refused(
      run,
      startPreparedBy(run, () => change(run))
    )

    // The same start again: the chat starts.
    run.setIdentityLost(false)
    run.setInstance(run.placement.daemon.instance)
    run.setStartedAtMs(run.placement.daemon.startedAtMs)
    await started(run)
  })

  it('starts nothing in the app when the daemon it was admitted on is lost while preparing', async () => {
    const run = await provenRun('fallback')
    // Without the proof, a preparation that ends this way hands the launch back to the caller.
    await refused(
      run,
      startPreparedBy(run, () => run.setIdentityLost(true), null)
    )
  })

  it('starts nothing in the app when the connection is gone as the spawn is due', async () => {
    const run = await provenRun('unsent')
    // A request that was never sent started nothing: without the proof the caller launches itself.
    run.dropConnectionAtNextSpawn()
    await refused(run)
  })

  it('may start in the app when the same daemon start only cannot relay it', async () => {
    const run = await provenRun('folder')
    // Still that start, still nothing else listed for the chat: the caller's own launch is due.
    await expect(startPreparedBy(run, () => {}, null)).resolves.toBeNull()
    expect(spawnsOn(run)).toBe(0)
  })

  it('starts nothing beside an agent its daemon registered for the chat while preparing', async () => {
    const run = await provenRun('late-sibling')
    let sibling = ''
    await refused(
      run,
      startPreparedBy(run, async () => {
        sibling = await spawnTestRelay(run.host, run.dir, run.chatKey)
      })
    )

    // That agent ended, with nothing left under its pid or in its group: the chat starts.
    await run.host.close(sibling, undefined)
    await started(run)
  })

  it('starts nothing when its daemon gives no listing once the spawn is prepared', async () => {
    const run = await provenRun('unanswered')
    await refused(
      run,
      startPreparedBy(run, () => run.setChatListing('unanswered'))
    )
    await refused(
      run,
      startPreparedBy(run, () => run.setChatListing({ as: 'another-daemon-start' }))
    )
  })

  it('starts nothing when the chat record cannot say a start was admitted on proof', async () => {
    const run = await provenRun('unmarked')
    installProviderRelayRecords(null)
    await refused(run)
    expect(run.record.lastRunPlacement).not.toHaveProperty('restartByProof')
  })

  it('starts nothing under another daemon start, which lists nothing for the chat', async () => {
    const run = await provenRun('elsewhere')
    const other = await createTestHost({
      prefix: 'orca-relay-elsewhere-current-',
      instance: `daemon-start-current-${randomUUID()}`,
      agentPid: goneAgent().pid
    })
    // New agents start under `other`, a daemon of this build too.
    other.setDaemonProcess({ ...run.daemon, pid: process.pid })
    routeTestRelayClients(other.client, [run.client])

    await refused(run)
    expect(spawnsOn(other)).toBe(0)
  })

  it("leaves a daemon an older build left running to that daemon's word, as before", async () => {
    await journal.publish()
    const run = await endedUnprovenRun(
      'older',
      goneAgent(),
      undefined,
      undefined,
      PROTOCOL_VERSION - 1
    )
    const current = await createTestHost({
      prefix: 'orca-relay-older-current-',
      instance: `daemon-start-current-${randomUUID()}`,
      agentPid: goneAgent().pid
    })
    routeTestRelayClients(current.client, [run.client])

    // No proof is taken there: the ask answers what it answers without one.
    await expect(
      providerRelayRunLiveness(run.record, { fresh: true, restart: true })
    ).resolves.toBe('kept')
    await refused(run)
    expect(current.calls).toEqual([])
    expect(run.record.lastRunPlacement).not.toHaveProperty('restartByProof')
  })
})

// Claude's opener asks first for a kept agent only, and its SDK's spawn asks again on its own.
describeUnix('an ask admitted on proof that starts nothing itself', () => {
  it('marks the chat record before it returns, so the start that follows is held to it', async () => {
    const run = await provenRun('opener')
    await expect(run.launch('reattach')).resolves.toBeNull()
    expect(run.record.lastRunPlacement).toMatchObject({
      relayId: run.relayId,
      restartByProof: true
    })

    // Before the spawn asks, its daemon drops the ended run and registers another agent of the
    // chat's: that daemon's word for the old run alone no longer starts one beside it.
    await daemonDropsEndedRun(run)
    const other = await spawnTestRelay(run.host, run.dir, run.chatKey)
    run.calls.length = 0
    await refused(run)

    await run.host.close(other, undefined)
    await started(run)
  })

  it('is refused when the chat record cannot take the mark', async () => {
    const run = await provenRun('opener-unmarked')
    installProviderRelayRecords(null)
    await expect(run.launch('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  })

  it('leaves no mark where the daemon itself reports the run over', async () => {
    const run = await provenRun('opener-ordinary')
    await daemonDropsEndedRun(run)
    await expect(run.launch('reattach')).resolves.toBeNull()
    expect(run.record.lastRunPlacement).not.toHaveProperty('restartByProof')
  })
})

describeUnix('a chat whose record says a start was admitted on proof', () => {
  it('starts nothing beside an agent registered after its daemon dropped the ended run', async () => {
    const run = await provenRun('marked')
    markAdmittedOnProof(run)
    // The agent of the start admitted earlier, whose spawn reply never arrived.
    const late = await spawnTestRelay(run.host, run.dir, run.chatKey)
    await daemonDropsEndedRun(run)
    run.calls.length = 0

    await expect(
      providerRelayRunLiveness(run.record, { fresh: true, restart: true })
    ).resolves.toBe('kept')
    await refused(run)
    await expect(run.launch('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(run.calls).not.toContain('relayAttach')

    // An unanswered listing proves nothing either.
    run.setChatListing('unanswered')
    await refused(run)
    run.setChatListing('answered')

    // Retired: its daemon lists nothing for the chat any more.
    await run.host.close(late, undefined)
    expect(run.host.list(undefined, [run.chatKey]).relays).toEqual([])
    await started(run)
  })

  it('answers unknown, to be asked again, while its daemon gives no listing of the chat', async () => {
    const run = await provenRun('no-listing')
    markAdmittedOnProof(run)
    await daemonDropsEndedRun(run)
    const asked = () => providerRelayRunLiveness(run.record, { fresh: true, restart: true })

    // No answer names no writer: the start is refused for now, and the ask is worth repeating.
    run.setChatListing('unanswered')
    await expect(asked()).resolves.toBe('unknown')
    await refused(run)
    // A listing under another daemon start's name is no answer about this one either.
    run.setChatListing({ as: 'another-daemon-start' })
    await expect(asked()).resolves.toBe('unknown')
    await refused(run)

    run.setChatListing('answered')
    await expect(asked()).resolves.toBe('gone')
    await started(run)
  })

  it('keeps an ended sibling on a daemon start not proven to launch groups', async () => {
    // No record in the ownership journal: the pid that start lists may be a supervisor's, whose
    // exit says nothing about the agent under it.
    const run = await endedUnprovenRun('layout', goneAgent())
    markAdmittedOnProof(run)
    const sibling = await spawnTestRelay(run.host, run.dir, run.chatKey)
    await expect(run.host.close(sibling, undefined)).resolves.toBe(false)
    await daemonDropsEndedRun(run)

    await expect(
      providerRelayRunLiveness(run.record, { fresh: true, restart: true })
    ).resolves.toBe('kept')
    await refused(run)

    // With nothing else listed for the chat there is no pid to read: the chat starts.
    await run.host.close(sibling, undefined)
    expect(run.host.list(undefined, [run.chatKey]).relays).toEqual([])
    await started(run)
  })

  it('is asked only by a start: other asks take the daemon word as before', async () => {
    const run = await provenRun('other-asks')
    markAdmittedOnProof(run)
    await spawnTestRelay(run.host, run.dir, run.chatKey)
    await daemonDropsEndedRun(run)

    await expect(providerRelayRunLiveness(run.record, { fresh: true })).resolves.toBe('gone')
  })
})

describeUnix('a chat with no such mark', () => {
  it('whose daemon reports the run over starts without any listing of the chat', async () => {
    const run = await provenRun('ordinary')
    await daemonDropsEndedRun(run)
    run.listPayloads.length = 0
    // Not even an unanswered one stands in its way.
    run.setChatListing('unanswered')

    await started(run)
    expect(run.record.lastRunPlacement).not.toHaveProperty('restartByProof')
  })
})
