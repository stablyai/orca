import { sha256 } from '@noble/hashes/sha256'
import { describe, expect, it, vi } from 'vitest'
import { computeMobileWebBundleId } from '../../../../src/shared/mobile-web-bundle/manifest-contract'
import type { MobileWebBundleFetchResult } from '../../transport/web-bundle/mobile-web-bundle-fetch'
import {
  createFakeGenerationFileSystem,
  FAKE_GENERATION_ROOT,
  type FakeGenerationFileSystem
} from './generation-file-system-fake'
import { createGenerationStore, type GenerationStore } from './generation-store'
import type { GenerationFileSystem } from './generation-store-file-system'
import { deriveHostCacheKey } from './host-cache-key'

const HOST = 'host-a'
const KEY = deriveHostCacheKey(HOST)
const at = (path: string): string => `${FAKE_GENERATION_ROOT}/${KEY}/${path}`

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// A real, verifiable one-asset build; the label makes its digest differ.
function build(label: string): MobileWebBundleFetchResult {
  const bytes = new TextEncoder().encode(`<p>${label}</p>`)
  const assets = [
    {
      path: 'index.html',
      sha256: toHex(sha256(bytes)),
      byteLength: bytes.byteLength,
      contentType: 'text/html'
    }
  ]
  return {
    manifest: {
      schemaVersion: 1,
      buildId: computeMobileWebBundleId(assets),
      minCompatibleRuntimeProtocolVersion: 0,
      runtimeProtocolVersion: 1,
      pageVersion: 1,
      entrypoint: 'index.html',
      totalBytes: bytes.byteLength,
      assets
    },
    assets: new Map([['index.html', bytes]]),
    reused: [],
    totalBytes: bytes.byteLength,
    elapsedMs: 0
  }
}

type Op = 'delete' | 'list' | 'fileExists' | 'moveDirectory' | 'readText'

// Injects failures and counts calls around the shared fake disk.
function faulty(base: FakeGenerationFileSystem) {
  const calls: { op: Op; uri: string }[] = []
  const failing = new Map<Op, (uri: string) => boolean>()
  const missing = new Set<string>()
  const guard = (op: Op, uri: string): void => {
    calls.push({ op, uri })
    if (failing.get(op)?.(uri) === true) {
      throw new Error(`simulated ${op} failure`)
    }
  }
  const fs: GenerationFileSystem = {
    ...base,
    list: async (uri) => (guard('list', uri), base.list(uri)),
    delete: async (uri) => (guard('delete', uri), base.delete(uri)),
    fileExists: async (uri) => (
      guard('fileExists', uri),
      missing.has(uri) ? false : base.fileExists(uri)
    ),
    moveDirectory: async (from, to) => (guard('moveDirectory', from), base.moveDirectory(from, to)),
    readText: async (uri) => (guard('readText', uri), base.readText(uri))
  }
  return {
    fs,
    calls,
    fail: (op: Op, when: ((uri: string) => boolean) | null) =>
      when === null ? failing.delete(op) : failing.set(op, when),
    // Report a file as absent without deleting it.
    hide: (uri: string) => missing.add(uri),
    count: (op: Op, uri: string) =>
      calls.filter((call) => call.op === op && call.uri === uri).length
  }
}

function setup(disk = createFakeGenerationFileSystem()) {
  const harness = faulty(disk)
  const store = createGenerationStore({ fileSystem: harness.fs })
  return { disk, harness, store }
}

async function commitActive(store: GenerationStore, label: string) {
  const staged = await store.stageGeneration(KEY, build(label))
  return store.commitGeneration(staged)
}

async function deferStage(store: GenerationStore, label: string) {
  const staged = await store.stageGeneration(KEY, build(label))
  await store.deferCommit(staged)
  return staged
}

const idOf = (label: string): string => build(label).manifest.buildId
const stageDir = (label: string): string => at(`tmp/${idOf(label)}`)
const activeManifest = (label: string): string => at(`generations/${idOf(label)}/manifest.json`)

async function failures(store: GenerationStore) {
  return (await store.readUpdateFailures()).filter((entry) => entry.hostId === HOST)
}

describe('a failed deferred commit', () => {
  it('T-D34a / T-D41b: a failure before deletion keeps the old build, records kept once and delivers the incident', async () => {
    const { harness, store } = setup()
    await commitActive(store, 'A')
    await deferStage(store, 'B')
    harness.hide(at(`tmp/${idOf('B')}/manifest.json`))
    const read = await store.readShellGeneration(HOST)
    expect(read).toMatchObject({
      resolution: 'resolved',
      active: { buildId: idOf('A') },
      incident: { failedBuildId: idOf('B'), cachedBuildId: idOf('A') }
    })
    expect(await failures(store)).toEqual([
      expect.objectContaining({
        reason: 'cache-write-failed',
        outcome: 'commit-failed',
        savedVersion: 'kept',
        offeredBuildId: idOf('B'),
        cachedBuildId: idOf('A'),
        hostId: HOST
      })
    ])
    // A refused build claims nothing and writes nothing more.
    expect(await store.claimUpdate(KEY, idOf('B'))).toEqual({ kind: 'refused' })
    await store.readShellGeneration(HOST)
    expect(await failures(store)).toHaveLength(1)
  })

  it('T-D34b / T-D42b: a failure after deletion records none and delivers a proven absence', async () => {
    const { harness, store } = setup()
    await commitActive(store, 'A')
    await deferStage(store, 'B')
    harness.fail('moveDirectory', () => true)
    const read = await store.readShellGeneration(HOST)
    expect(read).toMatchObject({
      resolution: 'resolved',
      active: null,
      incident: { failedBuildId: idOf('B'), cachedBuildId: null }
    })
    expect((await failures(store))[0]).toMatchObject({ savedVersion: 'none', cachedBuildId: null })
  })

  it('T-D42a / T-D45d: an unreadable read records unknown, delivers nothing, and a later read delivers the same incident', async () => {
    const { disk, harness, store } = setup()
    await commitActive(store, 'A')
    await deferStage(store, 'B')
    harness.hide(at(`tmp/${idOf('B')}/manifest.json`))
    disk.failReadsAt(`${KEY}/generations/${idOf('A')}/manifest.json`)
    // The memo from A's commit would answer without a read; a fresh store reads the disk.
    const first = await store.readShellGeneration(HOST)
    const held = first.resolution === 'resolved' ? first.incident : null
    // The commit deleted the memo, so the read hit the unreadable manifest.
    expect(first).toEqual({ resolution: 'unresolved' })
    expect(held).toBeNull()
    disk.failReadsAt(null)
    const second = await store.readShellGeneration(HOST)
    expect(second).toMatchObject({
      resolution: 'resolved',
      incident: { failedBuildId: idOf('B'), cachedBuildId: idOf('A') }
    })
    expect(await failures(store)).toEqual([
      expect.objectContaining({ savedVersion: 'unknown', cachedBuildId: null })
    ])
  })

  it('T-D42c: a listing that throws records unknown, rejects, and leaves the incident pending', async () => {
    const { harness, store } = setup()
    await commitActive(store, 'A')
    await deferStage(store, 'B')
    harness.hide(at(`tmp/${idOf('B')}/manifest.json`))
    // Let the commit's own listing pass; fail the one active read after it.
    let generationsLists = 0
    harness.fail('list', (uri) => uri === at('generations') && ++generationsLists === 2)
    await expect(store.readShellGeneration(HOST)).rejects.toThrow('simulated list failure')
    harness.fail('list', null)
    expect(await store.readShellGeneration(HOST)).toMatchObject({
      incident: { failedBuildId: idOf('B') }
    })
    expect((await failures(store))[0]).toMatchObject({ savedVersion: 'unknown' })
  })

  it('T-D42d: an actual failed deferred commit still reads the active tree once', async () => {
    const disk = createFakeGenerationFileSystem()
    const first = setup(disk)
    await commitActive(first.store, 'A')
    await first.store.stageGeneration(KEY, build('B'))
    const { harness, store } = setup(disk)
    harness.hide(at(`tmp/${idOf('B')}/manifest.json`))
    const read = await store.readShellGeneration(HOST)
    expect(read).toMatchObject({ incident: { failedBuildId: idOf('B') } })
    expect(harness.count('readText', activeManifest('A'))).toBe(1)
    expect(await failures(store)).toHaveLength(1)
  })

  it('T-D42d: one active read per open', async () => {
    const disk = createFakeGenerationFileSystem()
    const first = setup(disk)
    await commitActive(first.store, 'A')
    const { harness, store } = setup(disk)
    await store.readShellGeneration(HOST)
    expect(harness.count('readText', activeManifest('A'))).toBe(1)
    await store.readShellGeneration(HOST)
    expect(harness.count('readText', activeManifest('A'))).toBe(1)
  })

  it('T-D41a / T-D31a / T-D31f: after a restart, the spare read commits, records against its host and never consumes the incident', async () => {
    const disk = createFakeGenerationFileSystem()
    const before = setup(disk)
    await commitActive(before.store, 'A')
    await before.store.stageGeneration(KEY, build('B'))
    // Restart: the sweep re-adopts B as waiting.
    const { harness, store } = setup(disk)
    harness.hide(at(`tmp/${idOf('B')}/manifest.json`))
    expect((await store.readActiveGeneration(HOST))?.buildId).toBe(idOf('A'))
    expect((await store.readActiveGeneration(HOST))?.buildId).toBe(idOf('A'))
    const shell = await store.readShellGeneration(HOST)
    expect(shell).toMatchObject({
      incident: { failedBuildId: idOf('B'), cachedBuildId: idOf('A') }
    })
    expect(await failures(store)).toHaveLength(1)
  })

  it('T-D31g: two shells reading before the ack get one incident id from one record', async () => {
    const { harness, store } = setup()
    await commitActive(store, 'A')
    await deferStage(store, 'B')
    harness.hide(at(`tmp/${idOf('B')}/manifest.json`))
    const [left, right] = await Promise.all([
      store.readShellGeneration(HOST),
      store.readShellGeneration(HOST)
    ])
    const id = (read: typeof left) => (read.resolution === 'resolved' ? read.incident?.id : null)
    expect(id(left)).toBeDefined()
    expect(id(left)).toBe(id(right))
    expect(await failures(store)).toHaveLength(1)
  })

  it('T-D41c: an empty host id hashes, reads and writes nothing; the host’s own read commits', async () => {
    const disk = createFakeGenerationFileSystem()
    const before = setup(disk)
    await commitActive(before.store, 'A')
    await before.store.stageGeneration(KEY, build('B'))
    const { harness, store } = setup(disk)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await store.readActiveGeneration('')).toBeNull()
    expect(await store.readShellGeneration('')).toEqual({ resolution: 'unresolved' })
    expect(harness.calls).toEqual([])
    warn.mockRestore()
    expect((await store.readActiveGeneration(HOST))?.buildId).toBe(idOf('B'))
  })
})

describe('activation versus housekeeping', () => {
  it('T-D43a / T-D43c: a late eviction failure after the move still commits, with no refusal or record', async () => {
    const { harness, store } = setup()
    await store.readShellGeneration(HOST)
    harness.fail('list', (uri) => uri === FAKE_GENERATION_ROOT)
    expect((await commitActive(store, 'A')).buildId).toBe(idOf('A'))
    await deferStage(store, 'B')
    const read = await store.readShellGeneration(HOST)
    expect(read).toMatchObject({ active: { buildId: idOf('B') }, incident: null })
    expect(await failures(store)).toEqual([])
  })
})

describe('incident retirement', () => {
  async function withIncident() {
    const context = setup()
    await commitActive(context.store, 'A')
    await deferStage(context.store, 'B')
    context.harness.hide(at(`tmp/${idOf('B')}/manifest.json`))
    const read = await context.store.readShellGeneration(HOST)
    const id = read.resolution === 'resolved' ? (read.incident?.id ?? -1) : -1
    return { ...context, id }
  }

  const incidentOf = async (store: GenerationStore) => {
    const read = await store.readShellGeneration(HOST)
    return read.resolution === 'resolved' ? read.incident : 'unresolved'
  }

  it('T-D44a: stage cleanup never retires it', async () => {
    const { store } = await withIncident()
    const aborted = await store.stageGeneration(KEY, build('C'))
    await store.abortStagedGeneration(aborted)
    // A reader keeps D and its replacement E waiting, so neither commits over A.
    const hold = store.holdGeneration(KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    await deferStage(store, 'D')
    await deferStage(store, 'E')
    expect(await incidentOf(store)).toMatchObject({ failedBuildId: idOf('B') })
    hold.release()
  })

  it('T-D44b / T-D44d: a matching ack, a superseding commit or a cache delete retires it; a stale ack does not', async () => {
    const acked = await withIncident()
    acked.store.ackCommitIncident(KEY, acked.id + 1)
    expect(await incidentOf(acked.store)).not.toBeNull()
    acked.store.ackCommitIncident(KEY, acked.id)
    expect(await incidentOf(acked.store)).toBeNull()

    const superseded = await withIncident()
    await commitActive(superseded.store, 'C')
    expect(await incidentOf(superseded.store)).toBeNull()

    const deleted = await withIncident()
    await deleted.store.deleteHostCache(KEY)
    expect(await incidentOf(deleted.store)).toBeNull()
  })

  it('T-D44c: eviction does not retire it; the next read reconciles to a proven absence', async () => {
    const { store } = await withIncident()
    for (const other of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) {
      const key = deriveHostCacheKey(other)
      const staged = await store.stageGeneration(key, build(other))
      await store.commitGeneration(staged)
    }
    expect(await incidentOf(store)).toMatchObject({ failedBuildId: idOf('B'), cachedBuildId: null })
  })

  it('T-D44e: one incident per host; a newer failure replaces it', async () => {
    const { harness, store, id } = await withIncident()
    await deferStage(store, 'C')
    harness.hide(at(`tmp/${idOf('C')}/manifest.json`))
    const next = await incidentOf(store)
    expect(next).toMatchObject({ failedBuildId: idOf('C') })
    expect(next !== 'unresolved' && next !== null && next.id).toBeGreaterThan(id)
    expect(await failures(store)).toHaveLength(2)
  })
})

describe('no replayable stage (C1–C3)', () => {
  it('T-D51a / T-D51e: a same-build reuse whose stage delete fails twice is committed, with no record, and remembered', async () => {
    const { harness, store } = setup()
    await commitActive(store, 'A')
    await deferStage(store, 'A')
    harness.fail('delete', (uri) => uri === stageDir('A'))
    const deletesBefore = harness.count('delete', stageDir('A'))
    const read = await store.readShellGeneration(HOST)
    expect(read).toMatchObject({ active: { buildId: idOf('A') }, incident: null })
    // The reuse delete and exactly one discard retry.
    expect(harness.count('delete', stageDir('A')) - deletesBefore).toBe(2)
    expect(await failures(store)).toEqual([])
    expect(await store.claimUpdate(KEY, idOf('A'))).toMatchObject({ kind: 'claimed' })
  })

  for (const [first, second] of [
    ['A', 'B'],
    ['B', 'A']
  ] as const) {
    it(`T-D51b / T-D51f: a new build is refused while the orphan exists (${first} then ${second}, no digest order)`, async () => {
      const { harness, store } = setup()
      await commitActive(store, first)
      await deferStage(store, first)
      harness.fail('delete', (uri) => uri === stageDir(first))
      await store.readShellGeneration(HOST)
      await deferStage(store, second)
      const deletesBefore = harness.calls.filter((call) => call.op === 'delete').length
      const read = await store.readShellGeneration(HOST)
      expect(read).toMatchObject({
        active: { buildId: idOf(first) },
        incident: { failedBuildId: idOf(second), cachedBuildId: idOf(first) }
      })
      // The guard deletes nothing: past the existing kept-asset cleanup, only the refused stage's single discard runs.
      const deletes = harness.calls.filter((call) => call.op === 'delete').slice(deletesBefore)
      expect(deletes.map((call) => call.uri)).toEqual([
        at(`partial/${idOf(second)}`),
        stageDir(second)
      ])
      expect(await failures(store)).toEqual([
        expect.objectContaining({ savedVersion: 'kept', cachedBuildId: idOf(first) })
      ])
    })
  }

  it('T-D51c: after a restart the leftover is the active build, so it cannot replay over the refused one', async () => {
    const disk = createFakeGenerationFileSystem()
    const before = setup(disk)
    await commitActive(before.store, 'A')
    await deferStage(before.store, 'A')
    before.harness.fail('delete', (uri) => uri === stageDir('A'))
    await before.store.readShellGeneration(HOST)
    await deferStage(before.store, 'B')
    await before.store.readShellGeneration(HOST)
    const after = setup(disk)
    after.harness.fail('delete', (uri) => uri === stageDir('A'))
    expect(await after.store.readShellGeneration(HOST)).toMatchObject({
      active: { buildId: idOf('A') }
    })
  })

  it('T-D51d: a discard retry that succeeds leaves no orphan; B commits and nothing is adopted later', async () => {
    const disk = createFakeGenerationFileSystem()
    const { harness, store } = setup(disk)
    await commitActive(store, 'A')
    await deferStage(store, 'A')
    let attempts = 0
    harness.fail('delete', (uri) => uri === stageDir('A') && ++attempts === 1)
    await store.readShellGeneration(HOST)
    await deferStage(store, 'B')
    expect(await store.readShellGeneration(HOST)).toMatchObject({ active: { buildId: idOf('B') } })
    const restarted = setup(disk)
    expect(await restarted.store.readShellGeneration(HOST)).toMatchObject({
      active: { buildId: idOf('B') }
    })
    expect(disk.paths().some((path) => path.includes('/tmp/'))).toBe(false)
  })

  it('T-D51g: with readers, a foreground build whose waiting-stage delete fails is refused before any active deletion', async () => {
    const disk = createFakeGenerationFileSystem()
    const first = setup(disk)
    await commitActive(first.store, 'X')
    await first.store.stageGeneration(KEY, build('A'))
    // Restart: A is adopted as waiting; a reader keeps it from committing.
    const { harness, store } = setup(disk)
    const hold = store.holdGeneration(KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    expect(await store.readShellGeneration(HOST)).toMatchObject({ active: { buildId: idOf('X') } })
    harness.fail('delete', (uri) => uri === stageDir('A'))
    const staged = await store.stageGeneration(KEY, build('B'))
    await expect(store.commitGeneration(staged)).rejects.toThrow(/could not be removed/)
    expect(disk.paths()).toContain(`${KEY}/generations/${idOf('X')}/manifest.json`)
    hold.release()
    // B's refused stage was retired, so A is the sole stage a restart can adopt.
    const stages = disk
      .paths()
      .filter((path) => path.startsWith(`${KEY}/tmp/`) && path.endsWith('manifest.json'))
    expect(stages).toEqual([`${KEY}/tmp/${idOf('A')}/manifest.json`])
    // A was legitimately waiting before B was attempted and B never activated, so adopting A replays nothing.
    const restarted = setup(disk)
    expect(await restarted.store.readShellGeneration(HOST)).toMatchObject({
      active: { buildId: idOf('A') }
    })
    expect(disk.paths().some((path) => path.includes(idOf('B')))).toBe(false)
  })

  it('C3: a sweep root that cannot be deleted is swallowed and remembered; the guard checks each orphan once per new commit', async () => {
    const disk = createFakeGenerationFileSystem()
    const first = setup(disk)
    await commitActive(first.store, 'X')
    await first.store.stageGeneration(KEY, build('A'))
    await first.store.stageGeneration(KEY, build('B'))
    const { harness, store } = setup(disk)
    harness.fail('delete', (uri) => uri === at('tmp'))
    expect(await store.readShellGeneration(HOST)).toMatchObject({ active: { buildId: idOf('X') } })
    const manifestA = at(`tmp/${idOf('A')}/manifest.json`)
    const manifestB = at(`tmp/${idOf('B')}/manifest.json`)
    await expect(commitActive(store, 'C')).rejects.toThrow(/could not be removed/)
    // Checked before and after the (absent) waiting drop.
    expect(harness.count('fileExists', manifestA)).toBe(1)
    expect(harness.count('fileExists', manifestB)).toBe(1)
    harness.fail('delete', null)
    await disk.delete(at(`tmp/${idOf('A')}`))
    await disk.delete(at(`tmp/${idOf('B')}`))
    expect((await commitActive(store, 'D')).buildId).toBe(idOf('D'))
    const checks = harness.calls.filter((call) => call.op === 'fileExists').length
    expect((await commitActive(store, 'E')).buildId).toBe(idOf('E'))
    // With no orphans left, a new commit checks none: only its own stage and target manifests.
    expect(harness.calls.filter((call) => call.op === 'fileExists').length - checks).toBe(2)
  })

  it('C1: an earlier orphan refuses the foreground build before the legitimate waiting stage is dropped', async () => {
    const { harness, store } = setup()
    await commitActive(store, 'X')
    const aborted = await store.stageGeneration(KEY, build('O'))
    harness.fail('delete', (uri) => uri === stageDir('O'))
    await expect(store.abortStagedGeneration(aborted)).rejects.toThrow()
    harness.fail('delete', null)
    const hold = store.holdGeneration(KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    await deferStage(store, 'W')
    const staged = await store.stageGeneration(KEY, build('F'))
    const deletesBefore = harness.count('delete', stageDir('W'))
    await expect(store.commitGeneration(staged)).rejects.toThrow(/could not be removed/)
    // W still waits: it was never dropped or deleted.
    expect(await store.claimUpdate(KEY, idOf('W'))).toEqual({ kind: 'already-staged' })
    expect(harness.count('delete', stageDir('W')) - deletesBefore).toBe(0)
    hold.release()
  })
})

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
      const store = createGenerationStore({
        fileSystem: harness.fs,
        beforeHostFilesDeleted: async () => {
          if (failure === 'before') {
            throw new Error('spare drop failed')
          }
        }
      })
      await commitActive(store, 'X').catch(() => undefined)
      const hold = store.holdGeneration(KEY, {
        swap: () => {},
        askAgain: () => 0,
        latestRound: () => 0
      })
      await deferStage(store, 'W')
      if (failure === 'root') {
        harness.fail('delete', (uri) => uri === `${FAKE_GENERATION_ROOT}/${KEY}`)
      }
      await expect(store.deleteHostCache(KEY)).rejects.toThrow()
      harness.fail('delete', null)
      hold.release()
      expect(tmpStages(disk)).toEqual([`${KEY}/tmp/${idOf('W')}/manifest.json`])
      // The stage is no longer waiting, but it still refuses a new build while it is on disk.
      expect(await store.claimUpdate(KEY, idOf('W'))).toMatchObject({ kind: 'claimed' })
      const staged = await store.stageGeneration(KEY, build('N'))
      await expect(store.commitGeneration(staged)).rejects.toThrow(/could not be removed/)
    }
  })
})
