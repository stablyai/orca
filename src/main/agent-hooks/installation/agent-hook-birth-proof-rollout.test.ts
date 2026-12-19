import { mkdtempSync, rmSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  isAgentHookConsentProfile,
  readAgentHookRolloutV1,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { Store } from '../../persistence/loading-store/store'
import type * as UserDataPath from '../../persistence/loading-store/user-data-path'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import {
  recordRolloutPayload,
  resetRolloutConfigForTests
} from '../../updater/rollout/rollout-flags'
import type { LocalAgentHookFootprintResult } from './local-agent-hook-footprint'
import {
  _resetAgentHookBirthProofForTests,
  demandPendingAgentHookBirthProof,
  joinPendingAgentHookBirthProof,
  pendingAgentHookBirthProof,
  setAgentHookBirthProofObserver,
  startAgentHookBirthProof,
  type AgentHookBirthProofObservation
} from './agent-hook-birth-proof'
import { resolveBirthProofRollout } from './agent-hook-birth-proof-rollout'

const { mockMainSessionFetch, mockUserData, diskStall } = vi.hoisted(() => {
  const stall: { promise: Promise<void> | null } = { promise: null }
  return {
    mockMainSessionFetch: vi.fn<() => Promise<Response>>(),
    mockUserData: { dir: '/nonexistent' },
    diskStall: stall
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      if (diskStall.promise && String(args[0]).includes('rollout-flags.json')) {
        await diskStall.promise
      }
      return actual.writeFile(...args)
    }
  }
})

vi.mock('../../network/main-session-fetch', () => ({
  mainSessionFetch: () => mockMainSessionFetch()
}))

vi.mock('../../persistence/loading-store/user-data-path', async (importOriginal) => {
  const actual = await importOriginal<typeof UserDataPath>()
  return { ...actual, getCanonicalUserDataPath: () => mockUserData.dir }
})

const tempRoots: string[] = []
const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

const jsonResponse = (body: unknown, ok = true) =>
  new Response(JSON.stringify(body), {
    status: ok ? 200 : 503,
    headers: { 'content-type': 'application/json' }
  })

function provePackaged(input: {
  born?: boolean
  active?: boolean
  isPackaged?: boolean
  appVersion?: string
  installId?: string | null
  footprint?: () => Promise<LocalAgentHookFootprintResult>
  getSettings?: () => AgentHookConsentGlobalSettings | null | undefined
}) {
  const updateSettings = vi.fn()
  const proof = startAgentHookBirthProof(
    {
      profileBornThisLoad: input.born ?? true,
      updateSettings,
      ...(input.getSettings ? { getSettings: input.getSettings } : {})
    },
    {
      active: input.active ?? true,
      isServeMode: false,
      rootTrace: 'absent',
      isPackaged: input.isPackaged ?? true,
      appVersion: input.appVersion ?? '1.5.0',
      ...(input.installId !== undefined ? { installId: input.installId } : {}),
      readFootprint: () =>
        input.footprint?.() ?? Promise.resolve<LocalAgentHookFootprintResult>('absent')
    }
  )
  return { proof, updateSettings }
}

afterEach(async () => {
  vi.useRealTimers()
  diskStall.promise = null
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  mockMainSessionFetch.mockReset()
  mockUserData.dir = '/nonexistent'
  await closeTestStores()
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('resolves remote rollout dial without blocking on cache persistence, enforces dev control, and persists frozen arms through Store', async () => {
  mockUserData.dir = makeTempDir('orca-birth-rollout-')

  // Dial single-flight + stalled cache write: concurrent callers share one fetch and settle without waiting on disk.
  const nudgePayload = {
    id: 'camp-1',
    minVersion: '1.0.0',
    rollout: { version: 1, flags: { 'agent-hook-consent': { state: 'on', percent: 5 } } }
  }
  let releaseFetch!: (res: Response) => void
  let releaseDisk!: () => void
  diskStall.promise = new Promise<void>((resolve) => (releaseDisk = resolve))
  mockMainSessionFetch.mockImplementationOnce(
    () => new Promise<Response>((resolve) => (releaseFetch = resolve))
  )
  const seen: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((obs) => seen.push(obs))
  const treated = provePackaged({ installId: 'consent-install-3' })
  await vi.waitFor(() => expect(mockMainSessionFetch).toHaveBeenCalledTimes(1))
  const secondDial = resolveBirthProofRollout({
    appVersion: '1.5.0',
    installId: 'consent-install-13'
  })
  expect(mockMainSessionFetch).toHaveBeenCalledTimes(1)
  releaseFetch(jsonResponse(nudgePayload))
  await treated.proof
  expect(await secondDial).toEqual({
    admission: { version: 2, state: 'new', rolloutV1: 'control' },
    rolloutConfig: 'fetched'
  })
  expect(treated.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'treatment' }
  })
  expect(seen).toHaveLength(1)
  expect(seen[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'fetched' })
  expect(readAgentHookRolloutV1(seen[0]?.settings)).toBe('treatment')
  releaseDisk()
  diskStall.promise = null

  // Cached config does not refetch; buckets >5% and exact 5% get control.
  await recordRolloutPayload(nudgePayload)
  for (const [installId, expectedArm] of [
    ['consent-install-3', 'treatment'],
    ['consent-install-12093', 'control'],
    ['consent-install-13', 'control'],
    [null, 'control']
  ] as const) {
    _resetAgentHookBirthProofForTests()
    const obs: AgentHookBirthProofObservation[] = []
    setAgentHookBirthProofObserver((o) => obs.push(o))
    const run = provePackaged({ installId })
    await run.proof
    expect(run.updateSettings).toHaveBeenCalledExactlyOnceWith({
      agentHookAdmission: { version: 2, state: 'new', rolloutV1: expectedArm }
    })
    expect(obs[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'cached' })
  }
  expect(mockMainSessionFetch).toHaveBeenCalledTimes(1)

  // 0% => control, 100% (even with missing installId) => treatment, off => control.
  for (const [flagEntry, installId, expectedArm] of [
    [{ state: 'on', percent: 0 }, 'consent-install-3', 'control'],
    [{ state: 'on', percent: 100 }, null, 'treatment'],
    [{ state: 'off' }, 'consent-install-3', 'control']
  ] as const) {
    _resetAgentHookBirthProofForTests()
    resetRolloutConfigForTests()
    mockMainSessionFetch.mockResolvedValueOnce(
      jsonResponse({ rollout: { version: 1, flags: { 'agent-hook-consent': flagEntry } } })
    )
    const run = provePackaged({ installId })
    await run.proof
    expect(run.updateSettings).toHaveBeenCalledExactlyOnceWith({
      agentHookAdmission: { version: 2, state: 'new', rolloutV1: expectedArm }
    })
  }

  // Block without flag => absent_flag + control.
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  mockMainSessionFetch.mockResolvedValueOnce(
    jsonResponse({ rollout: { version: 1, flags: { 'shared-codex-servers': { state: 'on' } } } })
  )
  const absentObs: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => absentObs.push(o))
  const absentRun = provePackaged({ installId: 'consent-install-3' })
  await absentRun.proof
  expect(absentRun.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(absentObs[0]?.detail).toEqual({
    outcome: 'new',
    reason: 'clean',
    rollout_config: 'absent_flag'
  })

  // Network/HTTP failure => failed + control.
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  mockMainSessionFetch.mockRejectedValueOnce(new Error('network down'))
  const failedObs: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => failedObs.push(o))
  const failedRun = provePackaged({ installId: 'consent-install-3' })
  await failedRun.proof
  expect(failedRun.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(failedObs[0]?.detail).toEqual({
    outcome: 'new',
    reason: 'clean',
    rollout_config: 'failed'
  })

  // Unpackaged dev build always writes control even with a preloaded 100% flag block, and never fetches.
  await recordRolloutPayload({
    rollout: { version: 1, flags: { 'agent-hook-consent': { state: 'on', percent: 100 } } }
  })
  const callsBefore = mockMainSessionFetch.mock.calls.length
  _resetAgentHookBirthProofForTests()
  const devObs: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => devObs.push(o))
  const devRun = provePackaged({ isPackaged: false, installId: 'consent-install-3' })
  await devRun.proof
  expect(devRun.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(devObs[0]?.detail).toEqual({
    outcome: 'new',
    reason: 'clean',
    rollout_config: 'absent_flag'
  })
  expect(provePackaged({ active: false }).proof).toBeNull()
  expect(provePackaged({ born: false }).proof).toBeNull()
  expect(mockMainSessionFetch.mock.calls.length).toBe(callsBefore)

  // Real SQLite persistence round-trip: saved treatment and control arms survive reopen and never redraw across dial flips.
  for (const [installId, expectedArm, flipPayload] of [
    [
      'consent-install-3',
      'treatment',
      { rollout: { version: 1, flags: { 'agent-hook-consent': { state: 'off' } } } }
    ],
    [
      'consent-install-13',
      'control',
      { rollout: { version: 1, flags: { 'agent-hook-consent': { state: 'on', percent: 100 } } } }
    ]
  ] as const) {
    _resetAgentHookBirthProofForTests()
    resetRolloutConfigForTests()
    mockMainSessionFetch.mockResolvedValueOnce(jsonResponse(nudgePayload))
    const dataFile = join(makeTempDir(`orca-birth-persist-${expectedArm}-`), 'orca-data.json')
    const firstBoot = createSqliteTestStore(Store, { dataFile })
    expect(firstBoot.profileBornThisLoad).toBe(true)
    await startAgentHookBirthProof(firstBoot, {
      active: true,
      isPackaged: true,
      appVersion: '1.5.0',
      installId,
      rootTrace: 'absent',
      readFootprint: async () => 'absent'
    })
    await firstBoot.flushFinalOrThrowAsync()
    await closeTestStores()

    await recordRolloutPayload(flipPayload)
    _resetAgentHookBirthProofForTests()
    const reopened = createSqliteTestStore(Store, { dataFile })
    expect(reopened.profileBornThisLoad).toBe(false)
    expect(readAgentHookRolloutV1(reopened.getSettings())).toBe(expectedArm)
    expect(isAgentHookConsentProfile(reopened.getSettings(), true)).toBe(
      expectedArm === 'treatment'
    )
    expect(
      startAgentHookBirthProof(reopened, {
        active: true,
        isPackaged: true,
        appVersion: '1.5.0',
        installId,
        rootTrace: 'absent',
        readFootprint: async () => 'absent'
      })
    ).toBeNull()
    await closeTestStores()
  }
})

it('uses real default deadlines on one fake clock and settles demand waiters immediately without waiting on network', async () => {
  vi.useFakeTimers()
  mockUserData.dir = makeTempDir('orca-birth-launch-settle-')

  // Case 1: delayed footprint (100 ms), pending fetch -> demand waiter at 800 ms settles immediately with control + timeout.
  let releaseFootprint1!: (value: LocalAgentHookFootprintResult) => void
  let releaseSlowFetch!: (res: Response) => void
  mockMainSessionFetch.mockImplementationOnce(
    () => new Promise<Response>((resolve) => (releaseSlowFetch = resolve))
  )
  const obs1: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => obs1.push(o))
  const run1 = provePackaged({
    installId: 'consent-install-3',
    footprint: () => new Promise<LocalAgentHookFootprintResult>((r) => (releaseFootprint1 = r))
  })
  await vi.advanceTimersByTimeAsync(100)
  releaseFootprint1('absent')
  await vi.advanceTimersByTimeAsync(700)
  expect(pendingAgentHookBirthProof()).toBe(run1.proof)
  expect(run1.updateSettings).not.toHaveBeenCalled()

  // Demand waiter releases immediately (zero timer advance) and gets control + rollout_config 'timeout'.
  const demandWait = demandPendingAgentHookBirthProof()
  expect(demandWait).toBe(run1.proof)
  await demandWait
  expect(run1.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(obs1).toHaveLength(1)
  expect(obs1[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'timeout' })

  // Late fetch arrival (even with 100% treatment) cannot overwrite or emit a second observation.
  releaseSlowFetch(
    jsonResponse({
      rollout: { version: 1, flags: { 'agent-hook-consent': { state: 'on', percent: 100 } } }
    })
  )
  await recordRolloutPayload(null)
  expect(run1.updateSettings).toHaveBeenCalledTimes(1)
  expect(obs1).toHaveLength(1)

  // Case 2: demand waiter arrives DURING footprint -> waits for footprint only, then settles immediately without network wait.
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  let releaseFootprint2!: (value: LocalAgentHookFootprintResult) => void
  mockMainSessionFetch.mockImplementationOnce(() => new Promise<Response>(() => {}))
  const obs2: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => obs2.push(o))
  const run2 = provePackaged({
    installId: 'consent-install-3',
    footprint: () => new Promise<LocalAgentHookFootprintResult>((r) => (releaseFootprint2 = r))
  })
  let joined = false
  const joinPromise = joinPendingAgentHookBirthProof(Promise.resolve()).then(() => {
    joined = true
  })
  await vi.advanceTimersByTimeAsync(500)
  expect(joined).toBe(false)
  expect(run2.updateSettings).not.toHaveBeenCalled()

  releaseFootprint2('absent')
  await joinPromise
  expect(joined).toBe(true)
  expect(run2.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(obs2[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'timeout' })

  // Case 3: default 2,500 ms total budget with delayed footprint (1,000 ms) stays pending at 2,499 ms and settles at 2,500 ms.
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  let releaseFootprint3!: (value: LocalAgentHookFootprintResult) => void
  mockMainSessionFetch.mockImplementationOnce(() => new Promise<Response>(() => {}))
  const obs3: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => obs3.push(o))
  const run3 = provePackaged({
    installId: 'consent-install-3',
    footprint: () => new Promise<LocalAgentHookFootprintResult>((r) => (releaseFootprint3 = r))
  })
  await vi.advanceTimersByTimeAsync(1_000)
  releaseFootprint3('absent')
  await vi.advanceTimersByTimeAsync(1_499)
  expect(pendingAgentHookBirthProof()).toBe(run3.proof)
  expect(run3.updateSettings).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(1)
  await run3.proof
  expect(pendingAgentHookBirthProof()).toBeNull()
  expect(run3.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(obs3[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'timeout' })
})

it('settles synchronously before shutdown checkpoint without waking writers, and leaves interrupted footprints unrecorded', async () => {
  vi.useFakeTimers()
  mockUserData.dir = makeTempDir('orca-birth-shutdown-')

  // Subcase A: clean footprint at 100 ms, quit committed at 800 ms while fetch is still pending.
  vi.resetModules()
  const shutdownA = await import('../../startup/quit/host-shutdown-state')
  const birthA = await import('./agent-hook-birth-proof')
  const rolloutA = await import('../../updater/rollout/rollout-flags')
  const { Store: StoreA } = await import('../../persistence/loading-store/store')
  const harnessA = await import('../../persistence/persistence-test-harness')
  const dataFileA = join(makeTempDir('orca-birth-shutdown-a-'), 'orca-data.json')
  const storeA = harnessA.createSqliteTestStore(StoreA, { dataFile: dataFileA })

  let releaseFootprintA!: (value: LocalAgentHookFootprintResult) => void
  let releaseFetchA!: (res: Response) => void
  mockMainSessionFetch.mockImplementationOnce(
    () => new Promise<Response>((resolve) => (releaseFetchA = resolve))
  )
  const obsA: AgentHookBirthProofObservation[] = []
  birthA.setAgentHookBirthProofObserver((o) => obsA.push(o))
  const proofA = birthA.startAgentHookBirthProof(storeA, {
    active: true,
    isPackaged: true,
    appVersion: '1.5.0',
    installId: 'consent-install-3',
    rootTrace: 'absent',
    readFootprint: () => new Promise<LocalAgentHookFootprintResult>((r) => (releaseFootprintA = r))
  })
  const writerA = vi.fn()
  birthA.runAfterAgentHookBirthProof(proofA, writerA)

  await vi.advanceTimersByTimeAsync(100)
  releaseFootprintA('absent')
  await vi.advanceTimersByTimeAsync(700)
  expect(readAgentHookRolloutV1(storeA.getSettings())).toBe('unassigned')

  // Committed quit synchronously saves control/'timeout' before checkpoint, keeps proof pending for Grok skip, and never wakes writers.
  shutdownA.markHostShuttingDown()
  expect(readAgentHookRolloutV1(storeA.getSettings())).toBe('control')
  expect(birthA.pendingAgentHookBirthProof()).toBe(proofA)
  expect(obsA).toHaveLength(1)
  expect(obsA[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'timeout' })

  await storeA.flushFinalOrThrowAsync()
  await harnessA.closeTestStores()
  releaseFetchA(
    jsonResponse({
      rollout: { version: 1, flags: { 'agent-hook-consent': { state: 'on', percent: 100 } } }
    })
  )
  await vi.advanceTimersByTimeAsync(5_000)
  await rolloutA.recordRolloutPayload(null)
  expect(writerA).not.toHaveBeenCalled()
  expect(obsA).toHaveLength(1)

  const reopenedA = harnessA.createSqliteTestStore(StoreA, { dataFile: dataFileA })
  expect(readAgentHookRolloutV1(reopenedA.getSettings())).toBe('control')
  await harnessA.closeTestStores()

  // Subcase B: quit while footprint is still pending writes no admission and never wakes writers when footprint finishes late.
  vi.resetModules()
  const shutdownB = await import('../../startup/quit/host-shutdown-state')
  const birthB = await import('./agent-hook-birth-proof')
  const updateB = vi.fn()
  let releaseFootprintB!: (value: LocalAgentHookFootprintResult) => void
  mockMainSessionFetch.mockImplementationOnce(() => new Promise<Response>(() => {}))
  const proofB = birthB.startAgentHookBirthProof(
    { profileBornThisLoad: true, updateSettings: updateB },
    {
      active: true,
      isPackaged: true,
      appVersion: '1.5.0',
      installId: 'consent-install-3',
      rootTrace: 'absent',
      readFootprint: () =>
        new Promise<LocalAgentHookFootprintResult>((r) => (releaseFootprintB = r))
    }
  )
  const writerB = vi.fn()
  birthB.runAfterAgentHookBirthProof(proofB, writerB)

  shutdownB.markHostShuttingDown()
  expect(updateB).not.toHaveBeenCalled()
  expect(birthB.pendingAgentHookBirthProof()).toBe(proofB)
  releaseFootprintB('absent')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(updateB).not.toHaveBeenCalled()
  expect(writerB).not.toHaveBeenCalled()
})
