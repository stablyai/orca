import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DaemonProcessInspection from '../daemon/endpoint/identity/daemon-process-inspection'
import { providerRelayRunLiveness } from './app-provider-relays'
import { openTestDaemonOwnershipJournal } from './daemon-ownership-journal.test-fixture'
import {
  cleanupEndedUnprovenRuns,
  endedUnprovenRun,
  goneAgent
} from './provider-relay-ended-unproven-run.test-fixture'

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
