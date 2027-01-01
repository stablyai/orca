import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import { Store } from '../store'
import { DelayedAuthority, fixture } from './profile-state-delayed-authority-fixture'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

/** Repeated run ids are stored as one document, which refuses the first keyed run patch. */
function openStoreWithRepeatedRunIds() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-runs-fallback-'))
  installFakeAppEnvironment({ getPath: () => directory })
  const path = join(directory, 'profile-state.db')
  const initial = buildProfileStateCutoverFixture(directory)
  const run = { ...initial.automationRuns[0]!, runContext: null, sourceContext: null }
  const inner = new ProfileStateSqliteAuthority(path, 'fallback-test')
  inner.writeSerializedState(
    Buffer.from(
      JSON.stringify({
        ...initial,
        automationRuns: [
          { ...run, id: 'repeated' },
          { ...run, id: 'repeated' },
          { ...run, id: 'edited', status: 'dispatched', error: null }
        ]
      })
    )
  )
  const authority = new DelayedAuthority(inner)
  const store = new Store({
    dataFile: join(directory, 'orca-data.json'),
    profileStateAuthority: authority
  })
  cleanups.push(async () => {
    await store.freezeWritesAsync()
    rmSync(directory, { recursive: true, force: true })
  })
  const readState = () => {
    const reader = new ProfileStateSqliteAuthority(path, 'fallback-test')
    try {
      return JSON.parse(reader.readSerializedState() ?? '{}')
    } finally {
      reader.close()
    }
  }
  return { store, authority, readState }
}

it('neither loses nor doubles evicted prechecks when a run write retries and the profile reopens', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-prechecks-'))
  installFakeAppEnvironment({ getPath: () => directory })
  cleanups.push(async () => rmSync(directory, { recursive: true, force: true }))
  const { store, authority, readState } = await fixture()
  const [automation] = store.listAutomations()
  for (let i = 0; i < 12; i++) {
    const run = store.parts.automations.createAutomationRun(automation!, 1000 + i)
    store.parts.automations.updateAutomationRun({ runId: run.id, status: 'skipped_precheck' })
  }
  authority.failNextWrite()
  await expect(store.flushPendingOrThrowAsync({ trackedOnly: true })).rejects.toThrow(
    'profile_state_write_failed'
  )
  await store.flushPendingOrThrowAsync({ trackedOnly: true })

  const reopened = new Store({ serializedState: JSON.stringify(readState()) })
  const [item] = reopened.listAutomationsForScope({ includeWeeklyUsage: true }).items
  expect(item?.weeklyUsage).toMatchObject({
    runs: 12,
    modelStarts: 0,
    unknownModelStarts: 0,
    totalTokens: 0,
    historyIncomplete: false
  })
})

it('keeps a durable mutation when another edit lands before its run patch is refused', async () => {
  const { store, authority, readState } = openStoreWithRepeatedRunIds()
  let rolledBack = false
  const gate = authority.pause()
  const mutation = store.runDurableMutation(() => {
    store.parts.automations.updateAutomationRun({
      runId: 'edited',
      status: 'dispatch_failed',
      error: 'cancelled'
    })
    return {
      value: 'saved',
      rollback: () => {
        rolledBack = true
      }
    }
  })
  await gate.started.promise
  store.updateSettings({ httpProxyUrl: 'http://proxy.invalid:8080' })
  gate.finish.resolve()

  await expect(mutation).resolves.toBe('saved')
  expect(rolledBack).toBe(false)
  expect(authority.automationRunPatchCaptures).toHaveLength(1)
  const saved = readState()
  expect(
    saved.automationRuns.map(({ id, error }: { id: string; error: string | null }) => [id, error])
  ).toContainEqual(['edited', 'cancelled'])
  expect(Buffer.from(saved.settings.httpProxyUrl, 'base64').toString()).toBe(
    'vitest-sealed:http://proxy.invalid:8080'
  )
})

it('never saves the partial edits of a mutation that threw before the run patch was refused', async () => {
  const { store, authority, readState } = openStoreWithRepeatedRunIds()
  const before = readState()
  const gate = authority.pause()
  store.parts.automations.updateAutomationRun({
    runId: 'edited',
    status: 'dispatch_failed',
    error: 'cancelled'
  })
  const flush = store.flushPendingOrThrowAsync()
  await gate.started.promise
  const failed = store.runDurableMutation(
    () => {
      store.updateSettings({ terminalFontSize: 31 })
      throw new Error('half-applied')
    },
    { writeBehind: true }
  )
  gate.finish.resolve()

  await expect(failed).rejects.toThrow('half-applied')
  await expect(flush).rejects.toThrow('half-applied')
  expect(readState()).toEqual(before)
})
