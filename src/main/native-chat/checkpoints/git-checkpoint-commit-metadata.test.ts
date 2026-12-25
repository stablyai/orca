import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import {
  extractCommitMessageFromCatFile,
  formatCheckpointCommitMessage,
  parseCheckpointLfsFilters,
  readCheckpointLfsFilters
} from './git-checkpoint-commit-metadata'
import { readLfsFilterNames } from './git-checkpoint-lfs-filters'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'
import { restoreGitCheckpoint } from './git-checkpoint-restore'
import { resolveCleanHead } from './git-checkpoint-seed'

const execFileAsync = promisify(execFile)
const cleanupDirs: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(
    cleanupDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {}))
  )
})

const INHERITED_GIT_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES'
] as const

async function git(cwd: string, args: string[]): Promise<string> {
  const cleanEnv: NodeJS.ProcessEnv = { ...process.env }
  for (const key of INHERITED_GIT_ENV_KEYS) {
    delete cleanEnv[key]
  }
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...cleanEnv,
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  })
  return stdout.trim()
}

function isolateProcessGitConfig(): void {
  vi.stubEnv('GIT_CONFIG_GLOBAL', process.platform === 'win32' ? 'NUL' : '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
}

async function createTempRepo(prefix = 'orca-ckpt-meta-'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  cleanupDirs.push(dir)
  await git(dir, ['init', '-b', 'main'])
  return dir
}

async function installMockLfsFilter(
  repo: string,
  options: { filterName?: string; smudgeOnly?: boolean } = {}
): Promise<void> {
  const filterName = options.filterName ?? 'lfs'
  const cmd =
    filterName === 'lfs'
      ? 'cat'
      : `"${process.execPath.replaceAll('\\', '/')}" -e "process.stdin.pipe(process.stdout)" -- git-lfs`
  if (options.smudgeOnly) {
    await git(repo, ['config', `filter.${filterName}.smudge`, cmd])
    return
  }
  await git(repo, ['config', `filter.${filterName}.clean`, cmd])
  await git(repo, ['config', `filter.${filterName}.smudge`, 'cat'])
}

async function unsetFilterConfig(repo: string, filterName = 'lfs'): Promise<void> {
  for (const suffix of ['clean', 'smudge', 'process', 'required']) {
    await git(repo, ['config', '--unset-all', `filter.${filterName}.${suffix}`]).catch(() => {})
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  return stat(filePath).then(
    () => true,
    () => false
  )
}

async function listTempRestoreFiles(gitDir: string): Promise<string[]> {
  const entries = await readdir(gitDir)
  return entries.filter((name) => name.startsWith('orca-restore-'))
}

describe('git-checkpoint capture-time LFS filter metadata (STA-23556)', () => {
  it('authors checkpoint commits with an identity GitHub cannot attribute to a user account', async () => {
    isolateProcessGitConfig()
    const repo = await createTempRepo()
    await git(repo, ['commit', '--allow-empty', '-m', 'init'])
    await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
    const ref = 'refs/orca/checkpoints/identity/t1'
    await captureGitCheckpoint({ cwd: repo }, ref)
    expect(await git(repo, ['log', '-1', '--format=%an <%ae>', ref])).toBe(
      'Orca <checkpoints@orca.local>'
    )
    expect(await git(repo, ['log', '-1', '--format=%cn <%ce>', ref])).toBe(
      'Orca <checkpoints@orca.local>'
    )
  })

  it('formats, extracts, and strictly validates checkpoint LFS filter trailers', () => {
    const ref = 'refs/orca/checkpoints/s1/c1'
    expect(formatCheckpointCommitMessage(ref, [])).toBe(`orca checkpoint ref=${ref}`)
    expect(
      formatCheckpointCommitMessage(ref, [
        'lfs',
        'custom+lfs',
        'lfs',
        'x=y',
        'bad\nkey',
        '',
        'unspecified',
        'unset',
        'set',
        '_lfs'
      ])
    ).toBe(`orca checkpoint ref=${ref}\n\nOrca-Checkpoint-Lfs-Filters: ["_lfs","custom+lfs","lfs"]`)

    expect(parseCheckpointLfsFilters(`orca checkpoint ref=${ref}`)).toEqual([])
    expect(
      parseCheckpointLfsFilters(
        `orca checkpoint ref=${ref}\r\n\r\nOrca-Checkpoint-Lfs-Filters: ["lfs","custom+lfs","_lfs","x=y","bad\\nkey","","unspecified","unset","set",123]\r\n`
      )
    ).toEqual(['lfs', 'custom+lfs', '_lfs'])
    expect(
      parseCheckpointLfsFilters(`feat: spoofed commit\n\nOrca-Checkpoint-Lfs-Filters: ["lfs"]`)
    ).toEqual([])
    expect(
      parseCheckpointLfsFilters(`orca checkpoint ref=${ref}\n\nOrca-Checkpoint-Lfs-Filters: {bad`)
    ).toEqual([])
    expect(
      parseCheckpointLfsFilters(`orca checkpoint ref=${ref}\n\nOrca-Checkpoint-Lfs-Filters: "lfs"`)
    ).toEqual([])

    const signedCommit = [
      'tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      'author Orca <checkpoints@orca.local> 1700000000 +0000',
      'committer Orca <checkpoints@orca.local> 1700000000 +0000',
      'gpgsig -----BEGIN PGP SIGNATURE-----',
      ' ',
      ' iQIzBAABCAAdFiEEexample',
      ' -----END PGP SIGNATURE-----',
      '',
      `orca checkpoint ref=${ref}`,
      '',
      'Orca-Checkpoint-Lfs-Filters: ["custom+lfs","lfs"]',
      ''
    ].join('\n')
    expect(parseCheckpointLfsFilters(extractCommitMessageFromCatFile(signedCommit))).toEqual([
      'custom+lfs',
      'lfs'
    ])
  })

  it('protects untracked filter=lfs files and colliding dirs across dirty and clean-HEAD captures when filter.lfs.* is removed and .git/lfs is absent', async () => {
    isolateProcessGitConfig()

    for (const mode of ['dirty', 'clean-head', 'clean-head-smudge-only'] as const) {
      const repo = await createTempRepo()
      const filterName = mode === 'clean-head-smudge-only' ? 'custom-smudge' : 'lfs'
      await installMockLfsFilter(repo, {
        filterName,
        smudgeOnly: mode === 'clean-head-smudge-only'
      })
      await writeFile(path.join(repo, '.gitattributes'), `*.bin filter=${filterName}\n`, 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
      await writeFile(path.join(repo, 'collide'), 'orig\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])

      if (mode === 'dirty') {
        await writeFile(path.join(repo, 'precious.bin'), 'keep-me\n', 'utf8')
      } else {
        const cleanHead = await resolveCleanHead({ cwd: repo })
        expect(cleanHead?.lfsFilters).toEqual([filterName])
      }

      const ref = `refs/orca/checkpoints/sta23556/${mode}`
      await captureGitCheckpoint({ cwd: repo }, ref)

      await unsetFilterConfig(repo, filterName)
      expect(await readLfsFilterNames({ cwd: repo })).toEqual([])
      expect(await pathExists(path.join(repo, '.git', 'lfs'))).toBe(false)

      await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')
      await writeFile(path.join(repo, 'drop.txt'), 'remove-me\n', 'utf8')
      if (mode !== 'dirty') {
        await writeFile(path.join(repo, 'post.bin'), 'keep-post\n', 'utf8')
      }
      await rm(path.join(repo, 'collide'))
      await mkdir(path.join(repo, 'collide'))
      await writeFile(path.join(repo, 'collide', 'inside.bin'), 'collide-lfs\n', 'utf8')

      const bCollide = await RawWorkspaceBackup.create(path.join(repo, '.git'), `col-${mode}`)
      await expect(restoreGitCheckpoint({ cwd: repo }, ref, { backup: bCollide })).rejects.toThrow(
        /Git LFS files/
      )
      await bCollide.cleanup()
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v2\n')
      expect(await readFile(path.join(repo, 'collide', 'inside.bin'), 'utf8')).toBe('collide-lfs\n')

      await rm(path.join(repo, 'collide'), { recursive: true })
      await writeFile(path.join(repo, 'collide'), 'changed\n', 'utf8')
      const bClean = await RawWorkspaceBackup.create(path.join(repo, '.git'), `cln-${mode}`)
      expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup: bClean })).toBe(true)
      await bClean.cleanup()

      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await readFile(path.join(repo, 'collide'), 'utf8')).toBe('orig\n')
      expect(await pathExists(path.join(repo, 'drop.txt'))).toBe(false)
      if (mode === 'dirty') {
        expect(await readFile(path.join(repo, 'precious.bin'), 'utf8')).toBe('keep-me\n')
      } else {
        expect(await readFile(path.join(repo, 'post.bin'), 'utf8')).toBe('keep-post\n')
      }
      expect(await listTempRestoreFiles(path.join(repo, '.git'))).toEqual([])
    }
  })

  it.skipIf(process.platform === 'win32')(
    'protects untracked filter=lfs files and colliding dirs across WSL dirty and clean-HEAD captures after filter removal',
    async () => {
      isolateProcessGitConfig()

      for (const cleanHead of [false, true]) {
        const repo = await createTempRepo('orca-ckpt-wsl-meta-')
        await installMockLfsFilter(repo)
        await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
        await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
        await writeFile(path.join(repo, 'collide'), 'orig\n', 'utf8')
        await git(repo, ['add', '.'])
        await git(repo, ['commit', '-m', 'init'])
        if (!cleanHead) {
          await writeFile(path.join(repo, 'precious.bin'), 'wsl-keep\n', 'utf8')
        }

        const target = { cwd: repo, wslDistro: 'Ubuntu' }
        const ref = `refs/orca/checkpoints/sta23556/wsl-${cleanHead ? 'clean' : 'dirty'}`
        await captureGitCheckpoint(target, ref)

        await unsetFilterConfig(repo, 'lfs')
        expect(await readLfsFilterNames(target)).toEqual([])
        expect(await pathExists(path.join(repo, '.git', 'lfs'))).toBe(false)

        await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')
        await writeFile(path.join(repo, 'drop.txt'), 'remove\n', 'utf8')
        if (cleanHead) {
          await writeFile(path.join(repo, 'post.bin'), 'wsl-post\n', 'utf8')
        }
        await rm(path.join(repo, 'collide'))
        await mkdir(path.join(repo, 'collide'))
        await writeFile(path.join(repo, 'collide', 'inside.bin'), 'wsl-collide-lfs\n', 'utf8')

        const b1 = await RawWorkspaceBackup.create(path.join(repo, '.git'), `wsl1-${cleanHead}`)
        await expect(restoreGitCheckpoint(target, ref, { backup: b1 })).rejects.toThrow(
          /Git LFS files/
        )
        await b1.cleanup()
        expect(await readFile(path.join(repo, 'collide', 'inside.bin'), 'utf8')).toBe(
          'wsl-collide-lfs\n'
        )

        await rm(path.join(repo, 'collide'), { recursive: true })
        await writeFile(path.join(repo, 'collide'), 'changed\n', 'utf8')
        const b2 = await RawWorkspaceBackup.create(path.join(repo, '.git'), `wsl2-${cleanHead}`)
        expect(await restoreGitCheckpoint(target, ref, { backup: b2 })).toBe(true)
        await b2.cleanup()

        expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
        expect(await pathExists(path.join(repo, 'drop.txt'))).toBe(false)
        expect(
          await readFile(path.join(repo, cleanHead ? 'post.bin' : 'precious.bin'), 'utf8')
        ).toBe(cleanHead ? 'wsl-post\n' : 'wsl-keep\n')
      }
    }
  )

  it('protects custom LFS filters when uninstalled alone or while filter.lfs.* remains configured, with no .git/lfs', async () => {
    isolateProcessGitConfig()

    for (const keepStandardLfs of [false, true]) {
      const repo = await createTempRepo()
      await installMockLfsFilter(repo, { filterName: 'custom-lfs' })
      if (keepStandardLfs) {
        await installMockLfsFilter(repo, { filterName: 'lfs' })
      }
      await writeFile(
        path.join(repo, '.gitattributes'),
        '*.cbin filter=custom-lfs\n*.bin filter=lfs\n',
        'utf8'
      )
      await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
      await writeFile(path.join(repo, 'collide'), 'orig\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])
      await writeFile(path.join(repo, 'precious.cbin'), 'custom-keep\n', 'utf8')

      const ref = `refs/orca/checkpoints/sta23556/custom-${keepStandardLfs ? 'mixed' : 'solo'}`
      await captureGitCheckpoint({ cwd: repo }, ref)

      await unsetFilterConfig(repo, 'custom-lfs')
      expect(await readLfsFilterNames({ cwd: repo })).toEqual(keepStandardLfs ? ['lfs'] : [])
      expect(await pathExists(path.join(repo, '.git', 'lfs'))).toBe(false)

      await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')
      await writeFile(path.join(repo, 'drop.txt'), 'remove\n', 'utf8')
      await rm(path.join(repo, 'collide'))
      await mkdir(path.join(repo, 'collide'))
      await writeFile(path.join(repo, 'collide', 'inside.cbin'), 'custom-collide\n', 'utf8')

      const b1 = await RawWorkspaceBackup.create(
        path.join(repo, '.git'),
        `cust1-${keepStandardLfs}`
      )
      await expect(restoreGitCheckpoint({ cwd: repo }, ref, { backup: b1 })).rejects.toThrow(
        /Git LFS files/
      )
      await b1.cleanup()

      await rm(path.join(repo, 'collide'), { recursive: true })
      await writeFile(path.join(repo, 'collide'), 'changed\n', 'utf8')
      const b2 = await RawWorkspaceBackup.create(
        path.join(repo, '.git'),
        `cust2-${keepStandardLfs}`
      )
      expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup: b2 })).toBe(true)
      await b2.cleanup()

      expect(await readFile(path.join(repo, 'precious.cbin'), 'utf8')).toBe('custom-keep\n')
      expect(await pathExists(path.join(repo, 'drop.txt'))).toBe(false)
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
    }
  })

  it('protects submodule untracked LFS files independently when the submodule filter is removed and .git/lfs is absent', async () => {
    isolateProcessGitConfig()

    const subOrigin = await createTempRepo('orca-ckpt-sub-origin-')
    await writeFile(path.join(subOrigin, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(subOrigin, 'sub.ts'), 'sub-v1\n', 'utf8')
    await git(subOrigin, ['add', '.'])
    await git(subOrigin, ['commit', '-m', 'sub init'])

    const superRepo = await createTempRepo('orca-ckpt-super-')
    await writeFile(path.join(superRepo, 'root.ts'), 'root-v1\n', 'utf8')
    await git(superRepo, ['add', '.'])
    await git(superRepo, ['commit', '-m', 'root init'])
    await git(superRepo, ['-c', 'protocol.file.allow=always', 'submodule', 'add', subOrigin, 'sub'])
    await git(superRepo, ['commit', '-m', 'add sub'])

    const subDir = path.join(superRepo, 'sub')
    await installMockLfsFilter(subDir, { filterName: 'lfs' })
    await writeFile(path.join(subDir, 'sub-precious.bin'), 'sub-keep\n', 'utf8')

    const ref = 'refs/orca/checkpoints/sta23556/submodule'
    await captureGitCheckpoint({ cwd: superRepo }, ref)

    await unsetFilterConfig(subDir, 'lfs')
    expect(await readLfsFilterNames({ cwd: subDir })).toEqual([])
    const subGitCommon = path.resolve(subDir, await git(subDir, ['rev-parse', '--git-common-dir']))
    expect(await pathExists(path.join(subGitCommon, 'lfs'))).toBe(false)

    await writeFile(path.join(superRepo, 'root.ts'), 'root-v2\n', 'utf8')
    await writeFile(path.join(subDir, 'sub.ts'), 'sub-v2\n', 'utf8')
    await writeFile(path.join(subDir, 'sub-drop.txt'), 'remove\n', 'utf8')

    const backup = await RawWorkspaceBackup.create(path.join(superRepo, '.git'), 'sub-meta')
    expect(await restoreGitCheckpoint({ cwd: superRepo }, ref, { backup })).toBe(true)
    await backup.cleanup()

    expect(await readFile(path.join(superRepo, 'root.ts'), 'utf8')).toBe('root-v1\n')
    expect(await readFile(path.join(subDir, 'sub.ts'), 'utf8')).toBe('sub-v1\n')
    expect(await readFile(path.join(subDir, 'sub-precious.bin'), 'utf8')).toBe('sub-keep\n')
    expect(await pathExists(path.join(subDir, 'sub-drop.txt'))).toBe(false)
  })

  it('keeps non-LFS checkpoints trailer-free (#58121 invariant) while preserving raw-blob filter=lfs edits skipped at capture', async () => {
    isolateProcessGitConfig()

    // Non-LFS repo (no filter.lfs.*, no pointer blobs): no trailer written; raw filter=lfs files rewind and untracked files clean normally
    const plainRepo = await createTempRepo()
    await writeFile(path.join(plainRepo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(plainRepo, 'raw.bin'), 'raw-v1\n', 'utf8')
    await git(plainRepo, ['add', '.'])
    await git(plainRepo, ['commit', '-m', 'init'])

    const plainRef = 'refs/orca/checkpoints/sta23556/no-lfs-trailer'
    const { commitOid } = await captureGitCheckpoint({ cwd: plainRepo }, plainRef)
    const rawCommit = await git(plainRepo, ['cat-file', 'commit', commitOid])
    expect(rawCommit).not.toContain('Orca-Checkpoint-Lfs-Filters')

    await writeFile(path.join(plainRepo, 'raw.bin'), 'raw-v2\n', 'utf8')
    await writeFile(path.join(plainRepo, 'untracked.bin'), 'clean-me\n', 'utf8')

    const bPlain = await RawWorkspaceBackup.create(path.join(plainRepo, '.git'), 'no-trailer')
    expect(await restoreGitCheckpoint({ cwd: plainRepo }, plainRef, { backup: bPlain })).toBe(true)
    await bPlain.cleanup()

    expect(await readFile(path.join(plainRepo, 'raw.bin'), 'utf8')).toBe('raw-v1\n')
    expect(await pathExists(path.join(plainRepo, 'untracked.bin'))).toBe(false)

    // Pointer-text repo with no LFS filter configured: no trailer written; pointer-text files still rewind (#58121)
    const ptrRepo = await createTempRepo()
    const ptr = (seed: string) =>
      `version https://git-lfs.github.com/spec/v1\noid sha256:${createHash('sha256').update(seed).digest('hex')}\nsize ${seed.length}\n`
    await writeFile(path.join(ptrRepo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(ptrRepo, 'ptr.bin'), ptr('v1'), 'utf8')
    await git(ptrRepo, ['add', '.'])
    await git(ptrRepo, ['commit', '-m', 'init'])

    const ptrRef = 'refs/orca/checkpoints/sta23556/no-lfs-ptr'
    const ptrCaptured = await captureGitCheckpoint({ cwd: ptrRepo }, ptrRef)
    expect(await git(ptrRepo, ['cat-file', 'commit', ptrCaptured.commitOid])).not.toContain(
      'Orca-Checkpoint-Lfs-Filters'
    )

    await writeFile(path.join(ptrRepo, 'ptr.bin'), ptr('v2'), 'utf8')
    const bPtr = await RawWorkspaceBackup.create(path.join(ptrRepo, '.git'), 'no-trailer-ptr')
    expect(await restoreGitCheckpoint({ cwd: ptrRepo }, ptrRef, { backup: bPtr })).toBe(true)
    await bPtr.cleanup()

    expect(await readFile(path.join(ptrRepo, 'ptr.bin'), 'utf8')).toBe(ptr('v1'))

    // Pre-LFS raw HEAD blob skipped at capture, then filter removed with NO .git/lfs and NO pointer blobs
    const staleRepo = await createTempRepo()
    await writeFile(path.join(staleRepo, 'legacy.bin'), 'legacy-head\n', 'utf8')
    await writeFile(path.join(staleRepo, 'code.ts'), 'v1\n', 'utf8')
    await git(staleRepo, ['add', '.'])
    await git(staleRepo, ['commit', '-m', 'raw'])
    await installMockLfsFilter(staleRepo)
    await writeFile(path.join(staleRepo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    await git(staleRepo, ['add', '.gitattributes'])
    await git(staleRepo, ['commit', '-m', 'track'])
    await writeFile(path.join(staleRepo, 'legacy.bin'), 'pre-checkpoint-edit\n', 'utf8')

    const staleRef = 'refs/orca/checkpoints/sta23556/stale-no-dir-no-ptr'
    await captureGitCheckpoint({ cwd: staleRepo }, staleRef)
    await unsetFilterConfig(staleRepo, 'lfs')
    expect(await pathExists(path.join(staleRepo, '.git', 'lfs'))).toBe(false)

    await writeFile(path.join(staleRepo, 'code.ts'), 'v2\n', 'utf8')
    const bStale = await RawWorkspaceBackup.create(path.join(staleRepo, '.git'), 'stale-meta')
    expect(await restoreGitCheckpoint({ cwd: staleRepo }, staleRef, { backup: bStale })).toBe(true)
    await bStale.cleanup()

    expect(await readFile(path.join(staleRepo, 'legacy.bin'), 'utf8')).toBe('pre-checkpoint-edit\n')
    expect(await readFile(path.join(staleRepo, 'code.ts'), 'utf8')).toBe('v1\n')
  })

  it('fails closed when metadata cat-file fails and handles partial uninstall leaving filter.lfs.required=true', async () => {
    isolateProcessGitConfig()

    const repo = await createTempRepo()
    const ptr = (seed: string) =>
      `version https://git-lfs.github.com/spec/v1\noid sha256:${createHash('sha256').update(seed).digest('hex')}\nsize ${seed.length}\n`
    await installMockLfsFilter(repo)
    await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
    await writeFile(path.join(repo, 'ptr.bin'), ptr('v1'), 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])
    await writeFile(path.join(repo, 'precious.bin'), 'keep-me\n', 'utf8')

    // Missing commit OID must fail closed instead of silently returning [] and dropping LFS guards
    await expect(readCheckpointLfsFilters({ cwd: repo }, '0'.repeat(40))).rejects.toThrow()

    const ref = 'refs/orca/checkpoints/sta23556/partial-required'
    await captureGitCheckpoint({ cwd: repo }, ref)

    // Partial uninstall: remove clean/smudge/process but leave filter.lfs.required=true (with no .git/lfs)
    await unsetFilterConfig(repo, 'lfs')
    await git(repo, ['config', 'filter.lfs.required', 'true'])
    expect(await readLfsFilterNames({ cwd: repo })).toEqual([])
    expect(await pathExists(path.join(repo, '.git', 'lfs'))).toBe(false)

    await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')
    await rm(path.join(repo, 'ptr.bin'))
    await writeFile(path.join(repo, 'drop.txt'), 'remove\n', 'utf8')
    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'partial-req')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup })).toBe(true)
    await backup.cleanup()

    expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
    expect(await readFile(path.join(repo, 'ptr.bin'), 'utf8')).toBe(ptr('v1'))
    expect(await readFile(path.join(repo, 'precious.bin'), 'utf8')).toBe('keep-me\n')
    expect(await pathExists(path.join(repo, 'drop.txt'))).toBe(false)
  })
})
