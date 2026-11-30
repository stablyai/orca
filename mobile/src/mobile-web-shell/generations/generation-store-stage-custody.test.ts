import { describe, expect, it } from 'vitest'
import {
  createFakeGenerationFileSystem,
  FAKE_GENERATION_ROOT,
  type FakeGenerationFileSystem
} from './generation-file-system-fake'
import { createGenerationStore } from './generation-store'
import type { GenerationFileSystem } from './generation-store-file-system'
import { deriveHostCacheKey } from './host-cache-key'
import {
  HOST,
  KEY,
  at,
  build,
  faulty,
  setup,
  commitActive,
  deferStage,
  idOf,
  stageDir,
  failures
} from './generation-store-test-support.test-support'

describe('C1 custody findings', () => {
  const tmpStages = (disk: FakeGenerationFileSystem) =>
    disk
      .paths()
      .filter((path) => path.startsWith(`${KEY}/tmp/`) && path.endsWith('manifest.json'))
      .sort()

  it('C1-1: a staging root the sweep could not list refuses new builds until listed, and A alone replays only over its own predecessor', async () => {
    const disk = createFakeGenerationFileSystem()
    const first = setup(disk)
    await commitActive(first.store, 'X')
    await first.store.stageGeneration(KEY, build('A'))
    const { harness, store } = setup(disk)
    harness.fail('list', (uri) => uri === at('tmp'))
    // The read itself still answers; the unreadable root is not inferred empty.
    expect(await store.readShellGeneration(HOST)).toMatchObject({ active: { buildId: idOf('X') } })
    let staged = await store.stageGeneration(KEY, build('B'))
    await expect(store.commitGeneration(staged)).rejects.toThrow('simulated list failure')
    harness.fail('list', null)
    staged = await store.stageGeneration(KEY, build('B'))
    await expect(store.commitGeneration(staged)).rejects.toThrow(/could not be removed/)
    expect(tmpStages(disk)).toEqual([`${KEY}/tmp/${idOf('A')}/manifest.json`])
    const restarted = setup(disk)
    expect(await restarted.store.readShellGeneration(HOST)).toMatchObject({
      active: { buildId: idOf('A') }
    })
  })

  it('C1-1 / C1-4: a root delete that fails and a listing that then fails keep the host unresolved', async () => {
    const disk = createFakeGenerationFileSystem()
    const first = setup(disk)
    await commitActive(first.store, 'X')
    await first.store.stageGeneration(KEY, build('A'))
    await first.store.stageGeneration(KEY, build('B'))
    const { harness, store } = setup(disk)
    harness.fail('delete', (uri) => uri === at('tmp'))
    let lists = 0
    // The sweep's own listing passes (two stages, so none is adopted); the listing after the failed delete fails.
    harness.fail('list', (uri) => uri === at('tmp') && ++lists === 2)
    expect(await store.readShellGeneration(HOST)).toMatchObject({ active: { buildId: idOf('X') } })
    harness.fail('delete', null)
    await expect(commitActive(store, 'C')).rejects.toThrow(/could not be removed/)
    // A restart while both stages remain adopts neither (two stages) and keeps C refused only in memory.
    const restarted = setup(disk)
    expect(await restarted.store.readShellGeneration(HOST)).toMatchObject({
      active: { buildId: idOf('X') }
    })
    expect(tmpStages(disk)).toEqual([])
    await disk.delete(at(`tmp/${idOf('A')}`))
    await disk.delete(at(`tmp/${idOf('B')}`))
    expect((await commitActive(store, 'D')).buildId).toBe(idOf('D'))
  })

  it('C1-2: a failed foreground commit retires its stage and rethrows the original error; nothing replays later', async () => {
    const disk = createFakeGenerationFileSystem()
    const { harness, store } = setup(disk)
    await commitActive(store, 'A')
    harness.fail('moveDirectory', () => true)
    const failing = await store.stageGeneration(KEY, build('B'))
    await expect(store.commitGeneration(failing)).rejects.toThrow('simulated moveDirectory failure')
    harness.fail('moveDirectory', null)
    expect(tmpStages(disk)).toEqual([])
    expect((await commitActive(store, 'C')).buildId).toBe(idOf('C'))
    const restarted = setup(disk)
    expect(await restarted.store.readShellGeneration(HOST)).toMatchObject({
      active: { buildId: idOf('C') },
      incident: null
    })
    expect(await failures(restarted.store)).toEqual([])
  })

  it('C1-2: a moved source whose target lost its manifest still surfaces the original error', async () => {
    const { disk, store } = setup()
    await commitActive(store, 'A')
    disk.loseContentsOnMove()
    const staged = await store.stageGeneration(KEY, build('B'))
    await expect(store.commitGeneration(staged)).rejects.toThrow(/did not carry its manifest/)
    expect(tmpStages(disk)).toEqual([])
  })

  it('C1-2: a guard refusal retires the refused stage, and a failed retirement is remembered', async () => {
    const { harness, store, disk } = setup()
    await commitActive(store, 'X')
    const aborted = await store.stageGeneration(KEY, build('O'))
    harness.fail('delete', (uri) => uri === stageDir('O'))
    await expect(store.abortStagedGeneration(aborted)).rejects.toThrow()
    harness.fail('delete', null)
    const refused = await store.stageGeneration(KEY, build('B'))
    harness.fail('delete', (uri) => uri === stageDir('O') || uri === stageDir('B'))
    await expect(store.commitGeneration(refused)).rejects.toThrow(/could not be removed/)
    harness.fail('delete', null)
    await disk.delete(stageDir('O'))
    // B's failed retirement is itself an orphan, so C still waits for it.
    await expect(commitActive(store, 'C')).rejects.toThrow(/could not be removed/)
  })

  it('C1-4: a foreground same-build reuse whose stage delete rejects returns the active build, one retry, no record', async () => {
    const { harness, store } = setup()
    await commitActive(store, 'A')
    const again = await store.stageGeneration(KEY, build('A'))
    harness.fail('delete', (uri) => uri === stageDir('A'))
    const before = harness.count('delete', stageDir('A'))
    expect((await store.commitGeneration(again)).buildId).toBe(idOf('A'))
    expect(harness.count('delete', stageDir('A')) - before).toBe(2)
    expect(await failures(store)).toEqual([])
    harness.fail('delete', null)
    // The leftover A refuses a new build while it is on disk.
    await expect(commitActive(store, 'B')).rejects.toThrow(/could not be removed/)
  })

  it('C1-3: a stage deferred while a commit holds its activation waits for it and is not dropped by it', async () => {
    const disk = createFakeGenerationFileSystem()
    const harness = faulty(disk)
    let gated = false
    let reached: () => void = () => {}
    let release: () => void = () => {}
    const atGate = new Promise<void>((resolve) => (reached = resolve))
    const opened = new Promise<void>((resolve) => (release = resolve))
    // Block the commit before it drops the waiting stage: the window a replacement used to race into.
    const fs: GenerationFileSystem = {
      ...harness.fs,
      list: async (uri) => {
        if (gated && uri === at('generations')) {
          gated = false
          reached()
          await opened
        }
        return harness.fs.list(uri)
      }
    }
    const store = createGenerationStore({ fileSystem: fs })
    await commitActive(store, 'A')
    // The launch's one sweep runs at the first read, before anything stages, as in the app.
    await store.readShellGeneration(HOST)
    const hold = store.holdGeneration(KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    await deferStage(store, 'B')
    const later = await store.stageGeneration(KEY, build('C'))
    hold.release()
    gated = true
    const reading = store.readShellGeneration(HOST)
    await atGate
    const deferring = store.deferCommit(later)
    release()
    expect(await reading).toMatchObject({ active: { buildId: idOf('B') } })
    await deferring
    expect(await store.claimUpdate(KEY, idOf('C'))).toEqual({ kind: 'already-staged' })
    expect(tmpStages(disk)).toEqual([`${KEY}/tmp/${idOf('C')}/manifest.json`])
  })

  it('C1-3: a replacement queued before a foreground commit retires the old stage before the commit activates', async () => {
    const { disk, store } = setup()
    await commitActive(store, 'X')
    const hold = store.holdGeneration(KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    await deferStage(store, 'W')
    const replacement = await store.stageGeneration(KEY, build('R'))
    const foreground = await store.stageGeneration(KEY, build('F'))
    const replaced = store.deferCommit(replacement)
    const committed = store.commitGeneration(foreground)
    await replaced
    expect((await committed).buildId).toBe(idOf('F'))
    // W went with the replacement, and R was dropped as older than F: no stage is left to adopt.
    expect(tmpStages(disk)).toEqual([])
    hold.release()
  })

  it('C1-3: a host-root delete that fails keeps the waiting stage in custody', async () => {
    for (const failure of ['root', 'before'] as const) {
      const disk = createFakeGenerationFileSystem()
      const harness = faulty(disk)
      let spareDropFails = false
      const store = createGenerationStore({
        fileSystem: harness.fs,
        beforeHostFilesDeleted: async () => {
          if (spareDropFails) {
            throw new Error('spare drop failed')
          }
        }
      })
      expect((await commitActive(store, 'X')).buildId).toBe(idOf('X'))
      spareDropFails = failure === 'before'
      const hold = store.holdGeneration(KEY, {
        swap: () => {},
        askAgain: () => 0,
        latestRound: () => 0
      })
      await deferStage(store, 'W')
      if (failure === 'root') {
        harness.fail('delete', (uri) => uri === `${FAKE_GENERATION_ROOT}/${KEY}`)
      }
      await expect(store.deleteHostCache(KEY)).rejects.toThrow(
        failure === 'root' ? 'simulated delete failure' : 'spare drop failed'
      )
      harness.fail('delete', null)
      spareDropFails = false
      hold.release()
      expect(tmpStages(disk)).toEqual([`${KEY}/tmp/${idOf('W')}/manifest.json`])
      // The stage is no longer waiting, but it still refuses a new build while it is on disk.
      expect(await store.claimUpdate(KEY, idOf('W'))).toMatchObject({ kind: 'claimed' })
      const staged = await store.stageGeneration(KEY, build('N'))
      await expect(store.commitGeneration(staged)).rejects.toThrow(/could not be removed/)
    }
  })
})

describe('C2-1 queued deferral currentness', () => {
  const tmpStages = (disk: FakeGenerationFileSystem) =>
    disk
      .paths()
      .filter((path) => path.startsWith(`${KEY}/tmp/`) && path.endsWith('manifest.json'))
      .sort()

  const QUEUE_HOLDER_KEY = deriveHostCacheKey('queue-holder')

  // Holds the store queue inside a running read until released.
  function gatedStore() {
    const disk = createFakeGenerationFileSystem()
    const harness = faulty(disk)
    let gated = false
    let reached: () => void = () => {}
    let release: () => void = () => {}
    const atGate = new Promise<void>((resolve) => (reached = resolve))
    const opened = new Promise<void>((resolve) => (release = resolve))
    const fs: GenerationFileSystem = {
      ...harness.fs,
      list: async (uri) => {
        // A read for another host always lists its tree, so it reliably holds the queue.
        if (gated && uri === `${FAKE_GENERATION_ROOT}/${QUEUE_HOLDER_KEY}/generations`) {
          gated = false
          reached()
          await opened
        }
        return harness.fs.list(uri)
      }
    }
    const store = createGenerationStore({ fileSystem: fs })
    return {
      disk,
      harness,
      store,
      holdQueue: async () => {
        gated = true
        const holding = store.readShellGeneration('queue-holder')
        await atGate
        // Wrapped: returning the pending read itself would make this helper wait for it.
        return { holding }
      },
      release: () => release()
    }
  }

  async function withWaiting(context: ReturnType<typeof gatedStore>) {
    const { store } = context
    await commitActive(store, 'X')
    await store.readShellGeneration(HOST)
    const hold = store.holdGeneration(KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    await deferStage(store, 'W')
    const incoming = await store.stageGeneration(KEY, build('C'))
    return { hold, incoming }
  }

  for (const deleteFails of [false, true]) {
    it(`a deferral abandoned while queued retires only the incoming stage (delete ${deleteFails ? 'fails' : 'succeeds'})`, async () => {
      const context = gatedStore()
      const { store, disk, harness } = context
      const { hold, incoming } = await withWaiting(context)
      const { holding } = await context.holdQueue()
      let current = true
      const deferring = store.deferCommit(incoming, () => current)
      // Superseded while the deferral waits on the queue.
      current = false
      if (deleteFails) {
        harness.fail('delete', (uri) => uri === stageDir('C'))
      }
      context.release()
      await holding
      expect(await deferring).toBe(false)
      expect(await store.claimUpdate(KEY, idOf('W'))).toEqual({ kind: 'already-staged' })
      expect(tmpStages(disk)).toEqual(
        deleteFails
          ? [
              `${KEY}/tmp/${idOf('C')}/manifest.json`,
              `${KEY}/tmp/${idOf('W')}/manifest.json`
            ].sort()
          : [`${KEY}/tmp/${idOf('W')}/manifest.json`]
      )
      expect(await failures(store)).toEqual([])
      hold.release()
      if (deleteFails) {
        // The stale stage that could not be removed refuses a new build while it is on disk.
        harness.fail('delete', null)
        const next = await store.stageGeneration(KEY, build('N'))
        await expect(store.commitGeneration(next)).rejects.toThrow(/could not be removed/)
      } else {
        expect(await store.readShellGeneration(HOST)).toMatchObject({
          active: { buildId: idOf('W') },
          incident: null
        })
      }
    })
  }

  it('a deferral queued behind a host-cache delete adopts nothing and records nothing', async () => {
    const context = gatedStore()
    const { store, disk } = context
    const { hold, incoming } = await withWaiting(context)
    const { holding } = await context.holdQueue()
    const deleting = store.deleteHostCache(KEY)
    const deferring = store.deferCommit(incoming, () => true)
    context.release()
    await holding
    await deleting
    expect(await deferring).toBe(false)
    hold.release()
    expect(tmpStages(disk)).toEqual([])
    expect(await store.claimUpdate(KEY, idOf('C'))).toMatchObject({ kind: 'claimed' })
    expect(await store.readShellGeneration(HOST)).toMatchObject({ active: null, incident: null })
    expect(await failures(store)).toEqual([])
  })

  it('a current deferral resolves true only once the stage waits', async () => {
    const context = gatedStore()
    const { store } = context
    const { hold, incoming } = await withWaiting(context)
    const { holding } = await context.holdQueue()
    let settled = false
    const deferring = store
      .deferCommit(incoming, () => true)
      .then((kept) => {
        settled = true
        return kept
      })
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(await store.claimUpdate(KEY, idOf('W'))).toEqual({ kind: 'already-staged' })
    context.release()
    await holding
    expect(await deferring).toBe(true)
    expect(await store.claimUpdate(KEY, idOf('C'))).toEqual({ kind: 'already-staged' })
    hold.release()
  })

  it('P3 proof: a deferral during a commit gated after its final guard still waits for it', async () => {
    const disk = createFakeGenerationFileSystem()
    const harness = faulty(disk)
    let gate: Promise<void> | null = null
    let reached: () => void = () => {}
    const atGate = new Promise<void>((resolve) => (reached = resolve))
    let release: () => void = () => {}
    const store = createGenerationStore({
      fileSystem: harness.fs,
      beforeHostFilesDeleted: async () => {
        if (gate !== null) {
          reached()
          await gate
        }
      }
    })
    await commitActive(store, 'A')
    await store.readShellGeneration(HOST)
    const hold = store.holdGeneration(KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    await deferStage(store, 'B')
    const later = await store.stageGeneration(KEY, build('C'))
    hold.release()
    gate = new Promise<void>((resolve) => (release = resolve))
    const reading = store.readShellGeneration(HOST)
    await atGate
    const deferring = store.deferCommit(later)
    gate = null
    release()
    expect(await reading).toMatchObject({ active: { buildId: idOf('B') } })
    expect(await deferring).toBe(true)
    expect(await store.claimUpdate(KEY, idOf('C'))).toEqual({ kind: 'already-staged' })
    expect(tmpStages(disk)).toEqual([`${KEY}/tmp/${idOf('C')}/manifest.json`])
  })

  it('an unissued look-alike handle is refused and its directory is left alone', async () => {
    const { disk, store } = setup()
    await commitActive(store, 'A')
    const staged = await store.stageGeneration(KEY, build('B'))
    const lookalike = { ...staged }
    await expect(store.commitGeneration(lookalike)).rejects.toThrow(/did not issue/)
    await expect(store.deferCommit(lookalike)).rejects.toThrow(/did not issue/)
    expect(tmpStages(disk)).toEqual([`${KEY}/tmp/${idOf('B')}/manifest.json`])
  })
})

describe('C3 deferral currentness around the existence read', () => {
  const tmpStages = (disk: FakeGenerationFileSystem) =>
    disk
      .paths()
      .filter((path) => path.startsWith(`${KEY}/tmp/`) && path.endsWith('manifest.json'))
      .sort()
  const manifestOf = (label: string) => at(`tmp/${idOf(label)}/manifest.json`)

  // The incoming stage's existence read can be held open or made to reject.
  function existenceControlledStore(disk = createFakeGenerationFileSystem()) {
    const harness = faulty(disk)
    const control: {
      target: string | null
      gate: Promise<void> | null
      reject: boolean
      reached: () => void
    } = {
      target: null,
      gate: null,
      reject: false,
      reached: () => {}
    }
    const fs: GenerationFileSystem = {
      ...harness.fs,
      fileExists: async (uri) => {
        if (uri === control.target) {
          control.reached()
          if (control.gate !== null) {
            await control.gate
          }
          if (control.reject) {
            throw new Error('simulated existence read failure')
          }
        }
        return harness.fs.fileExists(uri)
      }
    }
    return { disk, harness, control, store: createGenerationStore({ fileSystem: fs }) }
  }

  async function withWaiting(store: ReturnType<typeof createGenerationStore>) {
    await commitActive(store, 'X')
    await store.readShellGeneration(HOST)
    const hold = store.holdGeneration(KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    await deferStage(store, 'W')
    const incoming = await store.stageGeneration(KEY, build('C'))
    return { hold, incoming }
  }

  it('C3-1: currentness lost while the existence read is in flight leaves the waiting stage and retires the incoming one', async () => {
    const { disk, control, store } = existenceControlledStore()
    const { hold, incoming } = await withWaiting(store)
    let release: () => void = () => {}
    const atRead = new Promise<void>((resolve) => (control.reached = resolve))
    control.gate = new Promise<void>((resolve) => (release = resolve))
    control.target = manifestOf('C')
    let current = true
    const deferring = store.deferCommit(incoming, () => current)
    await atRead
    current = false
    release()
    expect(await deferring).toBe(false)
    control.target = null
    expect(await store.claimUpdate(KEY, idOf('W'))).toEqual({ kind: 'already-staged' })
    expect(await store.claimUpdate(KEY, idOf('C'))).toMatchObject({ kind: 'claimed' })
    expect(tmpStages(disk)).toEqual([manifestOf('W').slice(FAKE_GENERATION_ROOT.length + 1)])
    hold.release()
    expect(await store.readShellGeneration(HOST)).toMatchObject({
      active: { buildId: idOf('W') },
      incident: null
    })
    expect(await failures(store)).toEqual([])
  })

  for (const deleteFails of [false, true]) {
    it(`C3-2: a rejected existence read retires the incoming stage once and rethrows for a current caller (delete ${deleteFails ? 'fails' : 'succeeds'})`, async () => {
      const { disk, harness, control, store } = existenceControlledStore()
      const { hold, incoming } = await withWaiting(store)
      control.target = manifestOf('C')
      control.reject = true
      if (deleteFails) {
        harness.fail('delete', (uri) => uri === stageDir('C'))
      }
      const deletesBefore = harness.count('delete', stageDir('C'))
      await expect(store.deferCommit(incoming, () => true)).rejects.toThrow(
        'simulated existence read failure'
      )
      control.target = null
      harness.fail('delete', null)
      expect(harness.count('delete', stageDir('C')) - deletesBefore).toBe(1)
      // The waiting stage is untouched and C never became waiting.
      expect(await store.claimUpdate(KEY, idOf('W'))).toEqual({ kind: 'already-staged' })
      expect(await failures(store)).toEqual([])
      hold.release()
      const next = await store.stageGeneration(KEY, build('N'))
      if (deleteFails) {
        // C is still whole on disk and remembered, so a new build waits for it.
        await expect(store.commitGeneration(next)).rejects.toThrow(/could not be removed/)
        // A restart finds two stages (W and C) and adopts neither: C never replays.
        expect(tmpStages(disk)).toEqual(
          [manifestOf('C'), manifestOf('W')]
            .map((uri) => uri.slice(FAKE_GENERATION_ROOT.length + 1))
            .sort()
        )
        const restarted = setup(disk)
        expect(await restarted.store.readShellGeneration(HOST)).toMatchObject({
          active: { buildId: idOf('X') },
          incident: null
        })
      } else {
        expect((await store.commitGeneration(next)).buildId).toBe(idOf('N'))
        expect(tmpStages(disk)).toEqual([])
        const restarted = setup(disk)
        expect(await restarted.store.readShellGeneration(HOST)).toMatchObject({
          active: { buildId: idOf('N') },
          incident: null
        })
      }
    })
  }

  it('C3-2: a rejected existence read for an abandoned caller resolves false instead of throwing', async () => {
    const { control, store, disk } = existenceControlledStore()
    const { hold, incoming } = await withWaiting(store)
    control.target = manifestOf('C')
    control.reject = true
    let current = true
    control.reached = () => {
      current = false
    }
    expect(await store.deferCommit(incoming, () => current)).toBe(false)
    control.target = null
    expect(await store.claimUpdate(KEY, idOf('W'))).toEqual({ kind: 'already-staged' })
    expect(tmpStages(disk)).toEqual([manifestOf('W').slice(FAKE_GENERATION_ROOT.length + 1)])
    expect(await failures(store)).toEqual([])
    hold.release()
  })
})
