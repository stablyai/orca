import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import {
  HELD_LOCK_UNINDEXED_PACK_THRESHOLD,
  readIndexedPackStems,
  writePackIndexUnderHeldLock
} from './repo-pack-index-held-lock'
import { supportsGeometricMaintenance } from './repo-pack-repack-guards'

const gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim()
const supported = process.platform !== 'win32' && supportsGeometricMaintenance(gitVersion)

describe.skipIf(!supported)('writePackIndexUnderHeldLock', () => {
  let repo: string
  let commonDir: string
  let packs: string
  const git = (args: string[], input?: string): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', input }).trim()
  const packStems = (): string[] =>
    readdirSync(packs)
      .filter((name) => name.endsWith('.pack'))
      .map((name) => name.slice(0, -'.pack'.length))
  const write = (canWrite = () => true): Promise<'written' | 'deferred'> =>
    writePackIndexUnderHeldLock({
      repoPath: repo,
      commonDir,
      env: offlineGitEnv(),
      signal: new AbortController().signal,
      canWrite
    })

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'orca-held-lock-'))
    commonDir = join(repo, '.git')
    packs = join(commonDir, 'objects', 'pack')
    git(['init', '-q'])
    git(['config', 'maintenance.auto', 'false'])
    // One import per pack, without a process per blob.
    const marks = Array.from(
      { length: HELD_LOCK_UNINDEXED_PACK_THRESHOLD },
      (_, index) => `blob\ndata ${String(index).length}\n${index}\ncheckpoint\n`
    )
    git(['-c', 'fastimport.unpackLimit=0', 'fast-import', '--quiet'], marks.join('\n'))
    writeFileSync(join(commonDir, 'objects', 'maintenance.lock'), '')
  })

  afterEach(() => rmSync(repo, { recursive: true, force: true }))

  // Imports 512 real packs, which outlasts the default timeout on a busy machine.
  it('indexes every pack while Git holds its maintenance lock, and leaves nothing behind', async () => {
    const before = packStems()
    expect(before).toHaveLength(HELD_LOCK_UNINDEXED_PACK_THRESHOLD)
    expect(await write()).toBe('written')
    const index = join(packs, 'multi-pack-index')
    expect((await readIndexedPackStems(index))?.size).toBe(HELD_LOCK_UNINDEXED_PACK_THRESHOLD)
    git(['multi-pack-index', 'verify'])
    expect(readdirSync(packs)).not.toContain('multi-pack-index.lock')
    expect(readdirSync(commonDir)).not.toContain('orca-pack-index-scratch')
    // Covered packs are no longer behind, so the next attempt has nothing to do.
    expect(await write()).toBe('deferred')
  }, 60_000)

  // Imports 512 real packs, which outlasts the default timeout on a busy machine.
  it.each([
    ['a pack was deleted', () => rmSync(join(packs, `${packStems()[0]}.pack`))],
    ['Git published its own index', () => git(['multi-pack-index', 'write'])]
  ])(
    'publishes nothing when %s during the build',
    async (_name, interfere) => {
      let checks = 0
      // The third check is the last one before publishing.
      const result = await write(() => {
        checks += 1
        if (checks === 3) {
          interfere()
        }
        return true
      })
      expect(checks).toBe(3)
      expect(result).toBe('deferred')
      const names = readdirSync(packs)
      expect(names).not.toContain('multi-pack-index.lock')
      if (names.includes('multi-pack-index')) {
        git(['multi-pack-index', 'verify'])
      }
    },
    60_000
  )

  // Imports 512 real packs, which outlasts the default timeout on a busy machine.
  it('leaves the index alone under maintenance that deletes packs before publishing', async () => {
    git(['config', 'maintenance.strategy', 'incremental'])
    expect(await write()).toBe('deferred')
    git(['config', 'maintenance.strategy', 'geometric'])
    writeFileSync(join(commonDir, 'gc.pid'), '1 host')
    expect(await write()).toBe('deferred')
    rmSync(join(commonDir, 'gc.pid'))
    const lock = join(packs, 'multi-pack-index.lock')
    writeFileSync(lock, 'git')
    expect(await write()).toBe('deferred')
    expect(readFileSync(lock, 'utf8')).toBe('git')
  }, 60_000)
})
