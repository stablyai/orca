import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DaemonProcessInspection from '../daemon/endpoint/identity/daemon-process-inspection'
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
import { spawnTestRelay } from './provider-relay-host.test-fixture'

// The scan that binds a daemon start to its ownership journal reads the daemon's command line
// first. Here that read is counted, and held while a test says so.
const commandLine = vi.hoisted((): { reads: number; held: Promise<void> | null } => ({
  reads: 0,
  held: null
}))
vi.mock('../daemon/endpoint/identity/daemon-process-inspection', async (importOriginal) => {
  const actual = await importOriginal<typeof DaemonProcessInspection>()
  return {
    ...actual,
    readProcessCommandLine: async (
      ...args: Parameters<typeof actual.readProcessCommandLine>
    ): ReturnType<typeof actual.readProcessCommandLine> => {
      commandLine.reads += 1
      await commandLine.held
      return actual.readProcessCommandLine(...args)
    }
  }
})

let journal: Awaited<ReturnType<typeof openTestDaemonOwnershipJournal>>
let clock: { mockRestore: () => void } | undefined

beforeEach(async () => {
  journal = await openTestDaemonOwnershipJournal()
  commandLine.reads = 0
  commandLine.held = null
})

afterEach(async () => {
  clock?.mockRestore()
  clock = undefined
  await cleanupEndedUnprovenRuns()
  await journal.remove()
})

/** The clock every later read sees, `ms` ahead of the real one. */
function laterBy(ms: number): void {
  clock?.mockRestore()
  const realNow = Date.now
  clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ms)
}

const describeUnix = process.platform === 'win32' ? describe.skip : describe

describeUnix("the scan of a daemon start's ownership journal", () => {
  const ask = (run: Awaited<ReturnType<typeof endedUnprovenRun>>, waitMs = 300) =>
    providerRelayRunLiveness(run.record, { fresh: true, restart: true, waitMs })

  it('runs once per daemon start however long it takes, and every ask meanwhile waits on it', async () => {
    await journal.publish()
    const run = await endedUnprovenRun('slow-scan', goneAgent())
    const held = Promise.withResolvers<void>()
    commandLine.held = held.promise

    // The scan outlasts the first ask, which proves nothing in its time.
    await expect(ask(run)).resolves.toBe('kept')
    expect(commandLine.reads).toBe(1)

    // Asks long after still find it under way: none starts another.
    laterBy(3_000)
    await expect(Promise.all([ask(run), ask(run)])).resolves.toEqual(['kept', 'kept'])
    laterBy(60_000)
    await expect(ask(run)).resolves.toBe('kept')
    expect(commandLine.reads).toBe(1)

    // It ends with the daemon's record found: the answer stands for that start.
    held.resolve()
    await expect(ask(run, 10_000)).resolves.toBe('gone')
    expect(commandLine.reads).toBe(1)
  })

  it('is asked again only once its "no" is two seconds old, counted from when the scan ended', async () => {
    // No record published: the scan ends with nothing proven.
    const run = await endedUnprovenRun('slow-no', goneAgent())
    const held = Promise.withResolvers<void>()
    commandLine.held = held.promise

    const first = ask(run, 10_000)
    await vi.waitFor(() => expect(commandLine.reads).toBe(1))
    // It took three seconds.
    laterBy(3_000)
    held.resolve()
    commandLine.held = null
    await expect(first).resolves.toBe('kept')

    // Its answer is new, however long ago the scan began.
    await expect(ask(run)).resolves.toBe('kept')
    laterBy(4_000)
    await expect(ask(run)).resolves.toBe('kept')
    expect(commandLine.reads).toBe(1)

    laterBy(6_000)
    await expect(ask(run)).resolves.toBe('kept')
    expect(commandLine.reads).toBe(2)
  })
})

type Run = Awaited<ReturnType<typeof endedUnprovenRun>>

// A scan can outlast the client's hold on the daemon start it is about, and still find that
// start's record: its answer is acted on only while the client speaks for that start.
describeUnix('a start admitted on proof whose journal scan ends after its last listing', () => {
  /**
   * A chat whose record says a start was admitted on proof, after the app reopened: its daemon
   * dropped the ended run and lists nothing for the chat, so no scan has run for that start.
   */
  async function reopenedMarkedRun(name: string): Promise<Run> {
    await journal.publish()
    const run = await endedUnprovenRun(name, goneAgent())
    run.record.lastRunPlacement = { ...run.placement, restartByProof: true }
    run.proveCloses()
    await run.host.close(run.relayId, undefined)
    expect(run.host.list(undefined, [run.chatKey]).relays).toEqual([])
    return run
  }

  /**
   * The chat's start. While its spawn is prepared, an agent of the chat's registers and ends with
   * its close unproven, so the listing at dispatch needs the scan, which is held. `prepared: null`
   * is a preparation that hands the launch back to the caller. Answers once the scan is reached.
   */
  async function startHeldAtScan(run: Run, prepared: 'spawn' | null) {
    const held = Promise.withResolvers<void>()
    commandLine.reads = 0
    const launching = launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: run.dir },
      {
        chatKey: run.chatKey,
        markers: { agent: 'claude-code', markers: [] },
        only: 'spawn',
        beforeSpawn: async (spec) => {
          run.leaveNextCloseUnproven()
          const sibling = await spawnTestRelay(run.host, run.dir, run.chatKey)
          await run.host.close(sibling, undefined)
          commandLine.held = held.promise
          return prepared === null ? null : spec
        }
      }
    )
    const settled = launching.then(
      (launched) => ({ launched, error: null }),
      (error: unknown) => ({ launched: null, error })
    )
    // The ask about the old run needed no scan: the first one is the dispatch listing's.
    await vi.waitFor(() => expect(commandLine.reads).toBe(1))
    return { settled, release: () => held.resolve() }
  }

  const spawnsOn = (run: Run): number => run.calls.filter((call) => call === 'relaySpawn').length

  it.each<[string, (run: Run) => void, 'spawn' | null]>([
    ['is no longer verified', (run) => run.setIdentityLost(true), 'spawn'],
    ['answers as another daemon start', (run) => run.setInstance('another-start'), 'spawn'],
    ['answers as a later start of the daemon', (run) => run.setStartedAtMs(1), 'spawn'],
    ['is no longer verified, the launch due back', (run) => run.setIdentityLost(true), null],
    ['answers as another daemon start, the launch due back', (run) => run.setInstance('x'), null]
  ])('starts nothing, in the app either, when its daemon %s', async (_name, change, prepared) => {
    const run = await reopenedMarkedRun('late-scan')
    run.calls.length = 0
    const { settled, release } = await startHeldAtScan(run, prepared)

    change(run)
    release()

    // The scan still found the old start's record: the client no longer speaks for that start.
    expect(await settled).toMatchObject({ error: expect.any(KeptProviderRelayUnreachableError) })
    expect(commandLine.reads).toBe(1)
    expect(spawnsOn(run)).toBe(0)
  })

  it('starts, or hands the launch back, when its daemon is still that start', async () => {
    const spawned = await reopenedMarkedRun('late-scan-same')
    spawned.calls.length = 0
    const relayed = await startHeldAtScan(spawned, 'spawn')
    relayed.release()
    const outcome = await relayed.settled
    expect(outcome.error).toBeNull()
    expect(spawnsOn(spawned)).toBe(1)
    await outcome.launched!.managed.close()

    const back = await reopenedMarkedRun('late-scan-back')
    const handed = await startHeldAtScan(back, null)
    handed.release()
    expect(await handed.settled).toEqual({ launched: null, error: null })
  })
})
