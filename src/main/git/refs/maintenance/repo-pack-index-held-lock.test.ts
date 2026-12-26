import { execFileSync, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import {
  HELD_LOCK_UNINDEXED_PACK_THRESHOLD,
  refreshPackIndexUnderHeldLock
} from './repo-pack-index-held-lock'
import {
  setHeldLockIndexPolicy,
  type HeldLockIndexAttempt
} from './repo-pack-index-held-lock-policy'
import {
  dropBrokenPackIndex,
  readIndexedPackStems,
  recoverAbandonedPackIndexSwap
} from './repo-pack-index-swap-recovery'
import { supportsGeometricMaintenance } from './repo-pack-repack-guards'

const gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim()
// One over the threshold, so a clone with one indexed pack still qualifies.
const PACK_COUNT = HELD_LOCK_UNINDEXED_PACK_THRESHOLD + 1
const supported = process.platform !== 'win32' && supportsGeometricMaintenance(gitVersion)

describe.skipIf(!supported)('refreshPackIndexUnderHeldLock', () => {
  let template: string
  let root: string
  let repo: string
  let commonDir: string
  let packs: string
  let index: string
  let enabled: boolean
  let attempts: HeldLockIndexAttempt[]
  const git = (args: string[], cwd = repo, input?: string): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', input }).trim()
  const packStems = (): string[] =>
    readdirSync(packs)
      .filter((name) => name.endsWith('.pack'))
      .map((name) => name.slice(0, -'.pack'.length))
  const refresh = (canWrite = () => true) =>
    refreshPackIndexUnderHeldLock({
      repoPath: repo,
      commonDir,
      isWsl: false,
      hasPackBitmap: false,
      env: offlineGitEnv(),
      signal: new AbortController().signal,
      canWrite
    })
  /** Runs `interfere` at the last check before the swap. */
  const refreshDuring = (interfere: () => void) => {
    let checks = 0
    return refresh(() => {
      checks += 1
      if (checks === 2) {
        interfere()
      }
      return true
    })
  }

  // Imports over 512 real packs, which outlasts the default timeout on a busy machine.
  beforeAll(() => {
    template = mkdtempSync(join(tmpdir(), 'orca-held-lock-template-'))
    git(['init', '-q'], template)
    git(['config', 'maintenance.auto', 'false'], template)
    // One import per pack, without a process per blob.
    const marks = Array.from(
      { length: PACK_COUNT },
      (_, at) => `blob\ndata ${String(at).length}\n${at}\ncheckpoint\n`
    )
    git(['-c', 'fastimport.unpackLimit=0', 'fast-import', '--quiet'], template, marks.join('\n'))
  }, 60_000)
  afterAll(() => rmSync(template, { recursive: true, force: true }))

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-held-lock-'))
    repo = join(root, 'repo')
    cpSync(template, repo, { recursive: true, preserveTimestamps: true })
    commonDir = join(repo, '.git')
    packs = join(commonDir, 'objects', 'pack')
    index = join(packs, 'multi-pack-index')
    const lock = join(commonDir, 'objects', 'maintenance.lock')
    writeFileSync(lock, '')
    const held = new Date('2026-01-01T00:00:00Z')
    utimesSync(lock, held, held)
    enabled = true
    attempts = []
    setHeldLockIndexPolicy({
      isEnabled: () => enabled,
      reportAttempt: (attempt) => attempts.push(attempt)
    })
  })
  afterEach(() => {
    setHeldLockIndexPolicy(null)
    rmSync(root, { recursive: true, force: true })
  })

  it('indexes every pack while Git holds its maintenance lock, and leaves nothing behind', async () => {
    expect(await refresh()).toBe('written')
    expect((await readIndexedPackStems(index))?.size).toBe(PACK_COUNT)
    git(['multi-pack-index', 'verify'])
    expect(readdirSync(packs)).not.toContain('multi-pack-index.lock')
    expect(readdirSync(commonDir)).not.toContain('orca-pack-index-scratch')
    expect(await refresh()).toBe('deferred')
    expect(attempts.map((attempt) => attempt.outcome)).toEqual(['written'])
  })

  it('only measures while the option is off', async () => {
    enabled = false
    expect(await refresh()).toBe('deferred')
    expect(await refresh()).toBe('deferred')
    expect(attempts).toMatchObject([{ enabled: false, outcome: 'would_write' }])
    expect(existsSync(index)).toBe(false)
  })

  // Git skips its own index write when only leftovers remain, then deletes them.
  it('never indexes packs that Git left out of the live index', async () => {
    const [kept] = packStems()
    git(['multi-pack-index', 'write', '--stdin-packs'], repo, `${kept}.idx\n`)
    expect(await refresh()).toBe('deferred')
    expect(attempts).toMatchObject([{ outcome: 'blocked', blockedBy: 'older_packs' }])
    expect(await readIndexedPackStems(index)).toEqual(new Set([kept]))
  })

  it('keeps the index Git published during the build', async () => {
    expect(await refreshDuring(() => git(['multi-pack-index', 'write']))).toBe('failed')
    expect(attempts).toMatchObject([{ outcome: 'blocked', blockedBy: 'store_changed' }])
    git(['multi-pack-index', 'verify'])
    expect(readdirSync(packs)).not.toContain('multi-pack-index.lock')
  })

  it('removes the new index when a pack it names was deleted during the swap', async () => {
    expect(await refreshDuring(() => rmSync(join(packs, `${packStems()[0]}.pack`)))).toBe('failed')
    expect(attempts).toMatchObject([{ outcome: 'rolled_back' }])
    expect(existsSync(index)).toBe(false)
    git(['multi-pack-index', 'write'])
  })

  it("defers to gc and to Git's own index lock", async () => {
    const gcPid = join(commonDir, 'gc.pid')
    writeFileSync(gcPid, '1 host')
    expect(await refresh()).toBe('deferred')
    rmSync(gcPid)
    const lock = join(packs, 'multi-pack-index.lock')
    writeFileSync(lock, 'git')
    expect(await refresh()).toBe('failed')
    expect(attempts.map((attempt) => attempt.blockedBy)).toEqual(['gc_running', 'index_busy'])
    expect(readFileSync(lock, 'utf8')).toBe('git')
  })

  it('frees the index lock a crashed swap left behind, but never one of Git’s', async () => {
    const lock = join(packs, 'multi-pack-index.lock')
    const scratch = join(commonDir, 'orca-pack-index-scratch')
    const crash = (pid: number): string => {
      const scratchPacks = join(scratch, 'objects', 'pack')
      mkdirSync(scratchPacks, { recursive: true })
      writeFileSync(join(scratch, 'owner'), JSON.stringify({ host: hostname(), pid }))
      const built = join(scratchPacks, 'multi-pack-index')
      writeFileSync(built, 'built')
      return built
    }
    const deadPid = spawnSync('true').pid
    linkSync(crash(process.pid), lock)
    await recoverAbandonedPackIndexSwap(commonDir)
    expect(existsSync(lock)).toBe(true)
    rmSync(lock)
    linkSync(crash(deadPid), lock)
    await recoverAbandonedPackIndexSwap(commonDir)
    expect(existsSync(lock)).toBe(false)
    expect(existsSync(scratch)).toBe(false)
    crash(deadPid)
    writeFileSync(lock, 'git')
    await recoverAbandonedPackIndexSwap(commonDir)
    expect(readFileSync(lock, 'utf8')).toBe('git')
  })

  it('drops an index that names a deleted pack, which Git cannot rewrite', async () => {
    git(['multi-pack-index', 'write'])
    expect(await dropBrokenPackIndex(packs)).toBe(false)
    const [gone] = packStems()
    rmSync(join(packs, `${gone}.pack`))
    rmSync(join(packs, `${gone}.idx`))
    expect(() => git(['multi-pack-index', 'write'])).toThrow()
    expect(await dropBrokenPackIndex(packs)).toBe(true)
    git(['multi-pack-index', 'write'])
  })
})
