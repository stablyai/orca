import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import type { CaptureLook } from './git-checkpoint-capture-look'
import {
  disableLfsFilterConfigArgs,
  parseLfsFilterConfig,
  readLfsFilterNames
} from './git-checkpoint-lfs-filters'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'
import { copyGitCheckpointRefIfUnchanged, restoreGitCheckpoint } from './git-checkpoint-restore'
import { resolveRestoreCandidatesWithFallbackLfs } from './git-checkpoint-restore-candidates'
import { prepareSeededRestoreContext } from './git-checkpoint-restore-context'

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

async function git(cwd: string, args: string[], envOverrides?: NodeJS.ProcessEnv): Promise<string> {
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
      GIT_COMMITTER_EMAIL: 'test@example.com',
      ...envOverrides
    }
  })
  return stdout.trim()
}

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

async function createTempRepo(): Promise<string> {
  const dir = await createTempDir('orca-ckpt-lfs-ptr-')
  await git(dir, ['init', '-b', 'main'])
  return dir
}

async function installMockLfsFilter(
  repo: string,
  options: { crlf?: boolean; trailingPadSpaces?: number; filterName?: string } = {}
): Promise<{ filterLogPath: string }> {
  const filterName = options.filterName ?? 'lfs'
  const gitCommonDir = path.resolve(repo, await git(repo, ['rev-parse', '--git-common-dir']))
  const filterLogPath = path.join(gitCommonDir, 'mock-lfs-calls.log')
  const scriptPath = path.join(gitCommonDir, 'mock-lfs-clean.cjs')
  const eol = options.crlf ? '\\r\\n' : '\\n'
  const pad = options.trailingPadSpaces ? ' '.repeat(options.trailingPadSpaces) : ''
  await writeFile(
    scriptPath,
    [
      'const fs = require("node:fs");',
      'const crypto = require("node:crypto");',
      'const chunks = [];',
      'process.stdin.on("data", (c) => chunks.push(c));',
      'process.stdin.on("end", () => {',
      '  const buf = Buffer.concat(chunks);',
      '  const sha = crypto.createHash("sha256").update(buf).digest("hex");',
      `  fs.appendFileSync(${JSON.stringify(filterLogPath)}, sha + "\\n");`,
      `  process.stdout.write("version https://git-lfs.github.com/spec/v1${eol}oid sha256:" + sha + "${eol}size " + buf.length + "${eol}${pad}");`,
      '});'
    ].join('\n'),
    'utf8'
  )
  const quotedScript = scriptPath.replaceAll('\\', '/')
  const quotedNode = process.execPath.replaceAll('\\', '/')
  const cleanCmd =
    filterName === 'lfs'
      ? `"${quotedNode}" "${quotedScript}"`
      : `"${quotedNode}" "${quotedScript}" git-lfs`
  await git(repo, ['config', `filter.${filterName}.clean`, cleanCmd])
  await git(repo, ['config', `filter.${filterName}.smudge`, 'cat'])
  await writeFile(filterLogPath, '', 'utf8')
  return { filterLogPath }
}

function isolateProcessGitConfig(): void {
  vi.stubEnv('GIT_CONFIG_GLOBAL', process.platform === 'win32' ? 'NUL' : '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
}

async function unsetFilterConfig(repo: string, filterName = 'lfs'): Promise<void> {
  for (const suffix of ['clean', 'smudge', 'process', 'required']) {
    await git(repo, ['config', '--unset-all', `filter.${filterName}.${suffix}`]).catch(() => {})
  }
}

async function listTempRestoreFiles(gitDir: string): Promise<string[]> {
  const entries = await readdir(gitDir)
  return entries.filter((name) => name.startsWith('orca-restore-'))
}

describe('git-checkpoint LFS pointer blob restore guard (STA-23516)', () => {
  it.skipIf(process.platform === 'win32')(
    'preserves edited LFS payload across off-tree symlink, external target, and gitignored target attribute drift',
    async () => {
      // Variant 1: off-tree symlink core.attributesFile retargeted away from worktree/LFS rules after capture
      const v1Repo = await createTempRepo()
      const extDir = await createTempDir('orca-ckpt-lfs-ext-')
      const v1Filter = await installMockLfsFilter(v1Repo)
      const extLink = path.join(extDir, 'ext-link')
      const extEmpty = path.join(extDir, 'empty.attrs')
      await writeFile(path.join(v1Repo, 'rules-lfs.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(extEmpty, '', 'utf8')
      await symlink(path.join(v1Repo, 'rules-lfs.attrs'), extLink)
      await git(v1Repo, ['config', 'core.attributesFile', extLink])
      await writeFile(path.join(v1Repo, 'model.bin'), 'initial-lfs-payload-v1\n', 'utf8')
      await writeFile(path.join(v1Repo, 'code.ts'), 'v1\n', 'utf8')
      await symlink('code.ts', path.join(v1Repo, 'code-link'))
      await git(v1Repo, ['add', '.'])
      await git(v1Repo, ['commit', '-m', 'init'])
      expect((await readFile(v1Filter.filterLogPath, 'utf8')).trim().length).toBeGreaterThan(0)
      await writeFile(v1Filter.filterLogPath, '', 'utf8')

      const v1Ref = 'refs/orca/checkpoints/sta23516/variant1'
      await captureGitCheckpoint({ cwd: v1Repo }, v1Ref)

      await rm(extLink)
      await symlink(extEmpty, extLink)
      await rm(path.join(v1Repo, 'code-link'))
      await symlink('model.bin', path.join(v1Repo, 'code-link'))
      await writeFile(path.join(v1Repo, 'model.bin'), 'edited-worktree-payload-v2', 'utf8')
      await writeFile(path.join(v1Repo, 'code.ts'), 'v2\n', 'utf8')

      const b1 = await RawWorkspaceBackup.create(path.join(v1Repo, '.git'), 'sta23516-v1')
      expect(await restoreGitCheckpoint({ cwd: v1Repo }, v1Ref, { backup: b1 })).toBe(true)
      await b1.cleanup()

      expect(await readFile(path.join(v1Repo, 'model.bin'), 'utf8')).toBe(
        'edited-worktree-payload-v2'
      )
      expect(await readFile(path.join(v1Repo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await readlink(path.join(v1Repo, 'code-link'))).toBe('code.ts')
      expect(await readFile(v1Filter.filterLogPath, 'utf8')).toBe('')
      expect(await listTempRestoreFiles(path.join(v1Repo, '.git'))).toEqual([])

      // Variant 2a: historical in-tree symlink -> external attrs file edited out, then deleted
      const v2aRepo = await createTempRepo()
      const v2aFilter = await installMockLfsFilter(v2aRepo)
      const extRules = path.join(extDir, 'ext-rules.attrs')
      await writeFile(extRules, '*.bin filter=lfs\n', 'utf8')
      await symlink(extRules, path.join(v2aRepo, 'attrs-link'))
      await git(v2aRepo, ['config', 'core.attributesFile', 'attrs-link'])
      await writeFile(path.join(v2aRepo, 'model.bin'), 'initial-lfs-v1\n', 'utf8')
      await writeFile(path.join(v2aRepo, 'code.ts'), 'v1\n', 'utf8')
      await git(v2aRepo, ['add', '.'])
      await git(v2aRepo, ['commit', '-m', 'init'])
      await writeFile(v2aFilter.filterLogPath, '', 'utf8')

      const v2aRef = 'refs/orca/checkpoints/sta23516/variant2a'
      await captureGitCheckpoint({ cwd: v2aRepo }, v2aRef)

      await writeFile(extRules, '', 'utf8')
      await writeFile(path.join(v2aRepo, 'model.bin'), 'edited-v2a-edit', 'utf8')
      await writeFile(path.join(v2aRepo, 'code.ts'), 'v2\n', 'utf8')
      const b2aEdit = await RawWorkspaceBackup.create(path.join(v2aRepo, '.git'), 'sta23516-2a-e')
      expect(await restoreGitCheckpoint({ cwd: v2aRepo }, v2aRef, { backup: b2aEdit })).toBe(true)
      await b2aEdit.cleanup()
      expect(await readFile(path.join(v2aRepo, 'model.bin'), 'utf8')).toBe('edited-v2a-edit')
      expect(await readFile(path.join(v2aRepo, 'code.ts'), 'utf8')).toBe('v1\n')

      await rm(extRules)
      await writeFile(path.join(v2aRepo, 'model.bin'), 'edited-v2a-del', 'utf8')
      await writeFile(path.join(v2aRepo, 'code.ts'), 'v3\n', 'utf8')
      const b2aDel = await RawWorkspaceBackup.create(path.join(v2aRepo, '.git'), 'sta23516-2a-d')
      expect(await restoreGitCheckpoint({ cwd: v2aRepo }, v2aRef, { backup: b2aDel })).toBe(true)
      await b2aDel.cleanup()
      expect(await readFile(path.join(v2aRepo, 'model.bin'), 'utf8')).toBe('edited-v2a-del')
      expect(await readFile(path.join(v2aRepo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await readFile(v2aFilter.filterLogPath, 'utf8')).toBe('')

      // Variant 2b: historical in-tree symlink -> gitignored attrs file edited out, then deleted
      const v2bRepo = await createTempRepo()
      const v2bFilter = await installMockLfsFilter(v2bRepo)
      await writeFile(path.join(v2bRepo, '.gitignore'), 'ignored-rules.attrs\n', 'utf8')
      await writeFile(path.join(v2bRepo, 'ignored-rules.attrs'), '*.bin filter=lfs\n', 'utf8')
      await symlink('ignored-rules.attrs', path.join(v2bRepo, 'attrs-link'))
      await git(v2bRepo, ['config', 'core.attributesFile', 'attrs-link'])
      await writeFile(path.join(v2bRepo, 'model.bin'), 'initial-lfs-v1\n', 'utf8')
      await writeFile(path.join(v2bRepo, 'code.ts'), 'v1\n', 'utf8')
      await git(v2bRepo, ['add', '.'])
      await git(v2bRepo, ['commit', '-m', 'init'])
      await writeFile(v2bFilter.filterLogPath, '', 'utf8')

      const v2bRef = 'refs/orca/checkpoints/sta23516/variant2b'
      await captureGitCheckpoint({ cwd: v2bRepo }, v2bRef)

      await writeFile(path.join(v2bRepo, 'ignored-rules.attrs'), '', 'utf8')
      await writeFile(path.join(v2bRepo, 'model.bin'), 'edited-v2b-edit', 'utf8')
      await writeFile(path.join(v2bRepo, 'code.ts'), 'v2\n', 'utf8')
      const b2bEdit = await RawWorkspaceBackup.create(path.join(v2bRepo, '.git'), 'sta23516-2b-e')
      expect(await restoreGitCheckpoint({ cwd: v2bRepo }, v2bRef, { backup: b2bEdit })).toBe(true)
      await b2bEdit.cleanup()
      expect(await readFile(path.join(v2bRepo, 'model.bin'), 'utf8')).toBe('edited-v2b-edit')
      expect(await readFile(path.join(v2bRepo, 'code.ts'), 'utf8')).toBe('v1\n')

      await rm(path.join(v2bRepo, 'ignored-rules.attrs'))
      await writeFile(path.join(v2bRepo, 'model.bin'), 'edited-v2b-del', 'utf8')
      await writeFile(path.join(v2bRepo, 'code.ts'), 'v3\n', 'utf8')
      const b2bDel = await RawWorkspaceBackup.create(path.join(v2bRepo, '.git'), 'sta23516-2b-d')
      expect(await restoreGitCheckpoint({ cwd: v2bRepo }, v2bRef, { backup: b2bDel })).toBe(true)
      await b2bDel.cleanup()
      expect(await readFile(path.join(v2bRepo, 'model.bin'), 'utf8')).toBe('edited-v2b-del')
      expect(await readFile(path.join(v2bRepo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await readFile(v2bFilter.filterLogPath, 'utf8')).toBe('')
      expect(await listTempRestoreFiles(path.join(v2bRepo, '.git'))).toEqual([])
    }
  )

  it('guards CRLF and space-padded LFS pointers across unset core.attributesFile and edited .git/info/attributes while restoring non-pointer files', async () => {
    const repo = await createTempRepo()
    const extDir = await createTempDir('orca-ckpt-lfs-crlf-')
    const { filterLogPath } = await installMockLfsFilter(repo, {
      crlf: true,
      trailingPadSpaces: 1000
    })
    const extAttrs = path.join(extDir, 'crlf.attrs')
    await writeFile(extAttrs, '*.bin filter=lfs\n', 'utf8')
    await git(repo, ['config', 'core.attributesFile', extAttrs])

    const proseDoc = [
      'version https://git-lfs.github.com/spec/v1',
      'oid sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      'size 42',
      'this trailing prose line means it is documentation not a pointer',
      ''
    ].join('\n')
    const tinyBinary = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x0a, 0x0d, 0x00])
    const largeText = 'x'.repeat(5000)

    await writeFile(path.join(repo, 'model.bin'), 'initial-crlf-lfs-v1\n', 'utf8')
    await writeFile(path.join(repo, 'docs.md'), proseDoc, 'utf8')
    await writeFile(path.join(repo, 'tiny.dat'), tinyBinary)
    await writeFile(path.join(repo, 'empty.txt'), '', 'utf8')
    await writeFile(path.join(repo, 'large.txt'), largeText, 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])
    await writeFile(filterLogPath, '', 'utf8')

    const ref = 'refs/orca/checkpoints/sta23516/crlf-and-unset'
    await captureGitCheckpoint({ cwd: repo }, ref)

    await git(repo, ['config', '--unset', 'core.attributesFile'])
    await writeFile(path.join(repo, 'model.bin'), 'edited-crlf-payload-v2', 'utf8')
    await writeFile(path.join(repo, 'docs.md'), 'modified-docs\n', 'utf8')
    await writeFile(path.join(repo, 'tiny.dat'), Buffer.from([1, 2, 3]))
    await writeFile(path.join(repo, 'empty.txt'), 'not-empty', 'utf8')
    await writeFile(path.join(repo, 'large.txt'), 'shrunk', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')

    const backup1 = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23516-crlf')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup: backup1 })).toBe(true)
    await backup1.cleanup()

    expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe('edited-crlf-payload-v2')
    expect(await readFile(path.join(repo, 'docs.md'), 'utf8')).toBe(proseDoc)
    expect(await readFile(path.join(repo, 'tiny.dat'))).toEqual(tinyBinary)
    expect(await readFile(path.join(repo, 'empty.txt'), 'utf8')).toBe('')
    expect(await readFile(path.join(repo, 'large.txt'), 'utf8')).toBe(largeText)
    expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
    expect(await readFile(filterLogPath, 'utf8')).toBe('')
    expect(await listTempRestoreFiles(path.join(repo, '.git'))).toEqual([])

    // Also verify .git/info/attributes edited after capture
    const infoRepo = await createTempRepo()
    const infoFilter = await installMockLfsFilter(infoRepo)
    const infoAttrs = path.join(infoRepo, '.git', 'info', 'attributes')
    await writeFile(infoAttrs, '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(infoRepo, 'model.bin'), 'initial-info-v1\n', 'utf8')
    await writeFile(path.join(infoRepo, 'code.ts'), 'v1\n', 'utf8')
    await git(infoRepo, ['add', '.'])
    await git(infoRepo, ['commit', '-m', 'init'])
    await writeFile(infoFilter.filterLogPath, '', 'utf8')

    const infoRef = 'refs/orca/checkpoints/sta23516/info-attrs'
    await captureGitCheckpoint({ cwd: infoRepo }, infoRef)

    await writeFile(infoAttrs, '', 'utf8')
    await writeFile(path.join(infoRepo, 'model.bin'), 'edited-info-payload-v2', 'utf8')
    await writeFile(path.join(infoRepo, 'code.ts'), 'v2\n', 'utf8')

    const backup2 = await RawWorkspaceBackup.create(path.join(infoRepo, '.git'), 'sta23516-info')
    expect(await restoreGitCheckpoint({ cwd: infoRepo }, infoRef, { backup: backup2 })).toBe(true)
    await backup2.cleanup()

    expect(await readFile(path.join(infoRepo, 'model.bin'), 'utf8')).toBe('edited-info-payload-v2')
    expect(await readFile(path.join(infoRepo, 'code.ts'), 'utf8')).toBe('v1\n')
    expect(await readFile(infoFilter.filterLogPath, 'utf8')).toBe('')
    expect(await listTempRestoreFiles(path.join(infoRepo, '.git'))).toEqual([])
  })
})

describe('git-checkpoint uninstalled LFS filter guard (STA-23544)', () => {
  it('preserves edited and unmodified smudged LFS files when filter.lfs.* is removed before rewind (with and without .git/lfs)', async () => {
    isolateProcessGitConfig()
    for (const withGitLfsDir of [false, true]) {
      const repo = await createTempRepo()
      if (withGitLfsDir) {
        await mkdir(path.join(repo, '.git', 'lfs'), { recursive: true })
      }
      await installMockLfsFilter(repo)
      await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(repo, 'model.bin'), 'initial-lfs-payload-v1\n', 'utf8')
      await writeFile(path.join(repo, 'weights.bin'), 'unmodified-smudged-payload\n', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])

      const ref = `refs/orca/checkpoints/sta23544/uninstalled-${withGitLfsDir ? 'with' : 'without'}`
      await captureGitCheckpoint({ cwd: repo }, ref)

      await unsetFilterConfig(repo, 'lfs')
      expect(await readLfsFilterNames({ cwd: repo })).toEqual([])

      await writeFile(path.join(repo, 'model.bin'), 'edited-worktree-payload-v2', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')

      const backup = await RawWorkspaceBackup.create(
        path.join(repo, '.git'),
        `sta23544-${withGitLfsDir}`
      )
      expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup })).toBe(true)
      await backup.cleanup()

      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe(
        'edited-worktree-payload-v2'
      )
      expect(await readFile(path.join(repo, 'weights.bin'), 'utf8')).toBe(
        'unmodified-smudged-payload\n'
      )
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await listTempRestoreFiles(path.join(repo, '.git'))).toEqual([])
    }
  })

  it('keeps pre-checkpoint edits to a raw-blob filter=lfs path that capture skipped once the filter is removed', async () => {
    isolateProcessGitConfig()
    const variants = [
      { withGitLfsDir: true, withSmudged: true },
      { withGitLfsDir: true, withSmudged: false },
      { withGitLfsDir: false, withSmudged: true }
    ]
    for (const { withGitLfsDir, withSmudged } of variants) {
      const repo = await createTempRepo()
      if (withGitLfsDir) {
        await mkdir(path.join(repo, '.git', 'lfs'), { recursive: true })
      }
      // Committed raw before LFS tracking, so its HEAD blob is not a pointer
      await writeFile(path.join(repo, 'legacy.bin'), 'legacy-head-v1\n', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'raw'])
      await installMockLfsFilter(repo)
      await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
      if (withSmudged) {
        await writeFile(path.join(repo, 'model.bin'), 'smudged-payload-v1\n', 'utf8')
      }
      await git(repo, ['add', '.gitattributes', ...(withSmudged ? ['model.bin'] : [])])
      await git(repo, ['commit', '-m', 'track'])
      await writeFile(path.join(repo, 'legacy.bin'), 'user-edit-before-checkpoint', 'utf8')

      const ref = `refs/orca/checkpoints/sta23544/stale-head-${withGitLfsDir}-${withSmudged}`
      await captureGitCheckpoint({ cwd: repo }, ref)
      await unsetFilterConfig(repo, 'lfs')
      await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')

      const backup = await RawWorkspaceBackup.create(
        path.join(repo, '.git'),
        `stale-${withSmudged}`
      )
      expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup })).toBe(true)
      await backup.cleanup()

      expect(await readFile(path.join(repo, 'legacy.bin'), 'utf8')).toBe(
        'user-edit-before-checkpoint'
      )
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await listTempRestoreFiles(path.join(repo, '.git'))).toEqual([])
    }
  })

  it('rejects unsafe filter names inferred from .gitattributes, partitions non-LFS filters, and handles mixed configured/uninstalled filters', async () => {
    isolateProcessGitConfig()

    // Defense-in-depth: disableLfsFilterConfigArgs blocks `=`/control-char injection while preserving valid configured names (e.g. `custom+lfs`, `_lfs`)
    expect(
      disableLfsFilterConfigArgs(['lfs', 'x.smudge=sh', 'bad\nkey', 'custom+lfs', '_lfs'])
    ).toEqual([
      '-c',
      'filter.lfs.clean=',
      '-c',
      'filter.lfs.smudge=',
      '-c',
      'filter.lfs.process=',
      '-c',
      'filter.lfs.required=false',
      '-c',
      'filter.custom+lfs.clean=',
      '-c',
      'filter.custom+lfs.smudge=',
      '-c',
      'filter.custom+lfs.process=',
      '-c',
      'filter.custom+lfs.required=false',
      '-c',
      'filter._lfs.clean=',
      '-c',
      'filter._lfs.smudge=',
      '-c',
      'filter._lfs.process=',
      '-c',
      'filter._lfs.required=false'
    ])
    const parsed = parseLfsFilterConfig(
      [
        'filter.lfs.clean\ngit-lfs clean -- %f',
        'filter.custom-lfs.process\ngit lfs filter-process',
        'filter.rot13.clean\ncat',
        'filter.render.smudge\ncat',
        'filter.custom-lfs.clean\ncat',
        ''
      ].join('\0')
    )
    expect(parsed.lfsFilters).toEqual(['lfs', 'custom-lfs'])
    expect([...parsed.nonLfsFilters]).toEqual(['rot13', 'render'])

    // Untrusted .gitattributes `filter=x.smudge=...` on a pointer path must NEVER be added to returned lfsFilters
    const injectRepo = await createTempRepo()
    const validSha = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    const pointerText = `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n`
    await writeFile(
      path.join(injectRepo, '.gitattributes'),
      '*.bin filter=x.smudge=echo-evil\n*.rot filter=rot13\n',
      'utf8'
    )
    await writeFile(path.join(injectRepo, 'model.bin'), pointerText, 'utf8')
    await writeFile(path.join(injectRepo, 'doc.rot'), pointerText, 'utf8')
    await writeFile(path.join(injectRepo, 'code.ts'), 'v1\n', 'utf8')
    await git(injectRepo, ['add', '.'])
    await git(injectRepo, ['commit', '-m', 'init'])
    await git(injectRepo, ['config', 'filter.rot13.clean', 'cat'])
    // Smudged payloads on disk make the pointer blobs evidence of an uninstalled LFS filter
    await writeFile(path.join(injectRepo, 'model.bin'), 'smudged-model-payload', 'utf8')
    await writeFile(path.join(injectRepo, 'doc.rot'), 'smudged-rot-payload', 'utf8')
    const commitOid = await git(injectRepo, ['rev-parse', 'HEAD'])
    const modelOid = await git(injectRepo, ['rev-parse', 'HEAD:model.bin'])
    const rotOid = await git(injectRepo, ['rev-parse', 'HEAD:doc.rot'])
    const codeOid = await git(injectRepo, ['rev-parse', 'HEAD:code.ts'])

    const ctx = await prepareSeededRestoreContext({ cwd: injectRepo }, { commitOid })
    try {
      await git(injectRepo, ['read-tree', commitOid], ctx.scratchEnv)
      const resolved = await resolveRestoreCandidatesWithFallbackLfs({
        target: { cwd: injectRepo },
        topTarget: ctx.topTarget,
        commitOid,
        rawEntries: [
          { relFromTop: 'model.bin', expectedBlobOid: modelOid, srcMode: '100644' },
          { relFromTop: 'doc.rot', expectedBlobOid: rotOid, srcMode: '100644' },
          { relFromTop: 'code.ts', expectedBlobOid: codeOid, srcMode: '100644' }
        ],
        sparseCheckout: false,
        wslDistro: undefined,
        lfsFilters: ctx.lfsFilters,
        lfsFilterConfig: ctx.lfsFilterConfig,
        scratchEnv: ctx.scratchEnv,
        liveAttrsTracker: ctx.liveAttrsTracker,
        checkpointCoreAttrs: { gitArgs: [], exemptPaths: new Set() }
      })
      expect(resolved.lfsFilters).toEqual(['lfs'])
      expect(resolved.diffEntries.map((entry) => entry.relFromTop)).toEqual(['code.ts'])
    } finally {
      await ctx.scratch.cleanup()
    }

    // Mixed state: custom-lfs stays configured while filter.lfs.* is uninstalled -> pointer on *.dat promotes 'lfs' too
    const mixedRepo = await createTempRepo()
    await installMockLfsFilter(mixedRepo, { filterName: 'custom-lfs' })
    await installMockLfsFilter(mixedRepo, { filterName: 'lfs' })
    await writeFile(
      path.join(mixedRepo, '.gitattributes'),
      '*.bin filter=custom-lfs\n*.dat filter=lfs\n',
      'utf8'
    )
    await writeFile(path.join(mixedRepo, 'a.bin'), 'custom-payload-v1\n', 'utf8')
    await writeFile(path.join(mixedRepo, 'b.dat'), 'standard-lfs-payload-v1\n', 'utf8')
    await writeFile(path.join(mixedRepo, 'code.ts'), 'v1\n', 'utf8')
    await git(mixedRepo, ['add', '.'])
    await git(mixedRepo, ['commit', '-m', 'init'])

    const mixedRef = 'refs/orca/checkpoints/sta23544/mixed-filters'
    await captureGitCheckpoint({ cwd: mixedRepo }, mixedRef)

    await unsetFilterConfig(mixedRepo, 'lfs')
    expect(await readLfsFilterNames({ cwd: mixedRepo })).toEqual(['custom-lfs'])

    await writeFile(path.join(mixedRepo, 'b.dat'), 'edited-dat-payload-v2', 'utf8')
    await writeFile(path.join(mixedRepo, 'extra.dat'), 'untracked-dat-lfs', 'utf8')
    await writeFile(path.join(mixedRepo, 'drop.txt'), 'untracked-drop', 'utf8')
    await writeFile(path.join(mixedRepo, 'code.ts'), 'v2\n', 'utf8')

    const mixedBackup = await RawWorkspaceBackup.create(
      path.join(mixedRepo, '.git'),
      'sta23544-mixed'
    )
    expect(await restoreGitCheckpoint({ cwd: mixedRepo }, mixedRef, { backup: mixedBackup })).toBe(
      true
    )
    await mixedBackup.cleanup()

    expect(await readFile(path.join(mixedRepo, 'b.dat'), 'utf8')).toBe('edited-dat-payload-v2')
    expect(await readFile(path.join(mixedRepo, 'extra.dat'), 'utf8')).toBe('untracked-dat-lfs')
    await expect(readFile(path.join(mixedRepo, 'drop.txt'), 'utf8')).rejects.toThrow()
    expect(await readFile(path.join(mixedRepo, 'code.ts'), 'utf8')).toBe('v1\n')
    expect(await listTempRestoreFiles(path.join(mixedRepo, '.git'))).toEqual([])
  })

  it('leaves out a new LFS file whose rule is only missing on disk', async () => {
    const repo = await createTempRepo()
    const target = { cwd: path.join(repo, 'sub') }
    await mkdir(target.cwd)
    await writeFile(path.join(target.cwd, 'code.txt'), 'v1\n', 'utf8')
    await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'lfs'])
    await git(repo, ['config', 'filter.lfs.clean', 'cat'])
    const [first, second] = ['refs/orca/checkpoints/look/t1', 'refs/orca/checkpoints/look/t2']
    await writeFile(path.join(target.cwd, 'code.txt'), 'v2\n', 'utf8')
    await captureGitCheckpoint(target, first)
    await writeFile(path.join(repo, '.gitattributes'), '# none\n', 'utf8')
    await writeFile(path.join(target.cwd, 'code.txt'), 'v3\n', 'utf8')
    await writeFile(path.join(target.cwd, 'file.bin'), 'raw', 'utf8')
    const look: CaptureLook = {}
    expect(await copyGitCheckpointRefIfUnchanged(target, first, second, true, look)).toBe(false)
    await captureGitCheckpoint(target, second, { look })

    expect(await git(repo, ['show', `${second}:sub/code.txt`])).toBe('v3')
    expect(await git(repo, ['ls-tree', '--name-only', second, 'sub/'])).toBe('sub/code.txt')
  })

  it('keeps an edit that moves over another file between the look and staging', async () => {
    const repo = await createTempRepo()
    const target = { cwd: repo }
    await writeFile(path.join(repo, 'x'), 'base', 'utf8')
    await writeFile(path.join(repo, 'y'), 'keep', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])
    await git(repo, ['config', 'filter.lfs.clean', 'cat'])
    const [first, second] = ['refs/orca/checkpoints/look/m1', 'refs/orca/checkpoints/look/m2']
    await writeFile(path.join(repo, 'x'), 'first', 'utf8')
    await captureGitCheckpoint(target, first)
    await writeFile(path.join(repo, 'x'), 'user', 'utf8')
    const look: CaptureLook = {}
    expect(await copyGitCheckpointRefIfUnchanged(target, first, second, true, look)).toBe(false)
    expect(look.dirty?.entries.map((entry) => entry.relFromTop)).toEqual(['x'])
    expect(look.clean).toBeUndefined()
    expect(look.differsFromHead).toBe(true)
    await rename(path.join(repo, 'x'), path.join(repo, 'y'))
    await captureGitCheckpoint(target, second, { look })

    expect(await git(repo, ['show', `${second}:y`])).toBe('user')
  })
})
