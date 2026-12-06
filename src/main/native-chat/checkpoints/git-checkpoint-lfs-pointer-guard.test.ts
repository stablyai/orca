import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import { buildCheckpointEnv } from './git-checkpoint-env'
import { isGitLfsPointer, parseCatFileBatchPointers } from './git-checkpoint-lfs-pointer'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'
import { restoreGitCheckpoint } from './git-checkpoint-restore'
import { filterNonLfsPointerRestoreCandidates } from './git-checkpoint-restore-candidates'
import { listManualSparseSkipWorktreeEntries } from './git-checkpoint-restore-inspect'

const execFileAsync = promisify(execFile)
const cleanupDirs: string[] = []

afterEach(async () => {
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
  options: { crlf?: boolean; trailingPadSpaces?: number } = {}
): Promise<{ filterLogPath: string }> {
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
  await git(repo, ['config', 'filter.lfs.clean', `"${quotedNode}" "${quotedScript}"`])
  await git(repo, ['config', 'filter.lfs.smudge', 'cat'])
  await writeFile(filterLogPath, '', 'utf8')
  return { filterLogPath }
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

  it('guards sparse skip-worktree manual entries, legacy modes, and fails closed on unknown modes', async () => {
    const repo = await createTempRepo()
    const extDir = await createTempDir('orca-ckpt-lfs-sparse-')
    const { filterLogPath } = await installMockLfsFilter(repo)
    const extAttrs = path.join(extDir, 'sparse.attrs')
    await writeFile(extAttrs, '*.bin filter=lfs\n', 'utf8')
    await git(repo, ['config', 'core.attributesFile', extAttrs])

    await writeFile(path.join(repo, 'model.bin'), 'initial-sparse-lfs-v1\n', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])

    await git(repo, ['sparse-checkout', 'init', '--no-cone'])
    await git(repo, ['sparse-checkout', 'set', '/*'])
    await rm(path.join(repo, 'model.bin'))
    await rm(path.join(repo, 'code.ts'))
    await git(repo, ['update-index', '--skip-worktree', 'model.bin', 'code.ts'])
    await writeFile(filterLogPath, '', 'utf8')

    // listManualSparseSkipWorktreeEntries reads mode + OID directly from the index without argv pathspecs
    const manualEntries = await listManualSparseSkipWorktreeEntries(
      { cwd: repo },
      buildCheckpointEnv()
    )
    expect(manualEntries.map((entry) => entry.relFromTop).sort()).toEqual(['code.ts', 'model.bin'])

    const filtered = await filterNonLfsPointerRestoreCandidates({
      topTarget: { cwd: repo },
      diffEntries: [],
      manualEntries,
      exemptPaths: new Set()
    })
    expect(filtered.manualEntries.map((entry) => entry.relFromTop)).toEqual(['code.ts'])

    // Legacy 100664 regular-file mode is still inspected as a regular file, whereas unknown modes fail closed
    const lfsEntry = manualEntries.find((entry) => entry.relFromTop === 'model.bin')!
    const legacyFiltered = await filterNonLfsPointerRestoreCandidates({
      topTarget: { cwd: repo },
      diffEntries: [{ ...lfsEntry, srcMode: '100664' }],
      manualEntries: [],
      exemptPaths: new Set()
    })
    expect(legacyFiltered.diffEntries).toEqual([])

    await expect(
      filterNonLfsPointerRestoreCandidates({
        topTarget: { cwd: repo },
        diffEntries: [{ ...lfsEntry, srcMode: '040000' }],
        manualEntries: [],
        exemptPaths: new Set()
      })
    ).rejects.toThrow(/Unexpected checkpoint tree entry mode/)
    expect(await readFile(filterLogPath, 'utf8')).toBe('')
  })

  it('matches git-lfs pointer decoding semantics and parses binary cat-file --batch framing', () => {
    const validSha = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    const validCases = [
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n\n`,
      `\nversion https://git-lfs.github.com/spec/v1\n\noid sha256:${validSha}\nsize 42 \n`,
      `version https://git-lfs.github.com/spec/v1\r\next-0-Foo_bar sha256:${validSha}\r\noid sha256:${validSha}\r\nsize 042\r\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\next-0-foo.bar-baz sha256:${validSha}\nsize +42\n`,
      `version https://hawser.github.com/spec/v1\noid sha256:${validSha}\nsize +0\n`,
      `version http://git-media.io/v/2\noid sha256:${validSha}\nsize -0\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 9223372036854775807\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n${' '.repeat(1000)}`
    ]
    for (const raw of validCases) {
      expect(isGitLfsPointer(Buffer.from(raw, 'utf8'))).toBe(true)
    }

    const invalidCases = [
      '',
      'version https://git-lfs.github.com/spec/v1\n',
      `version http://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n`,
      `\uFEFFversion https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n`,
      `version https://git-lfs.github.com/spec/v1\n   \noid sha256:${validSha}\nsize 42\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha.toUpperCase()}\nsize 1\n`,
      `version https://git-lfs.github.com/spec/v1\nsize 42\noid sha256:${validSha}\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\next-0-foo sha256:${validSha}\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize -1\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 9223372036854775808\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 10\nprose extra line\n`,
      `version https://git-lfs.github.com/spec/v1\next-0-${'a'.repeat(900)} sha256:${validSha}\noid sha256:${validSha}\nsize 1\n`
    ]
    for (const raw of invalidCases) {
      expect(isGitLfsPointer(Buffer.from(raw, 'utf8'))).toBe(false)
    }
    expect(
      isGitLfsPointer(Buffer.concat([Buffer.from(validCases[0]!, 'utf8'), Buffer.from('\0')]))
    ).toBe(false)

    // Binary framing: non-UTF8 blob containing embedded newlines alongside a valid pointer blob (both SHA-1 and SHA-256 OIDs)
    const oid1 = 'a'.repeat(40)
    const oid2 = 'b'.repeat(64)
    const binaryBlob = Buffer.from([0xff, 0x0a, 0x00, 0xfe, 0x0d, 0x0a, 0x80])
    const pointerBuf = Buffer.from(validCases[3]!, 'utf8')
    const batchStdout = Buffer.concat([
      Buffer.from(`${oid1} blob ${binaryBlob.length}\n`, 'utf8'),
      binaryBlob,
      Buffer.from('\n', 'utf8'),
      Buffer.from(`${oid2} blob ${pointerBuf.length}\n`, 'utf8'),
      pointerBuf,
      Buffer.from('\n', 'utf8')
    ])
    const found = new Set<string>()
    parseCatFileBatchPointers(batchStdout, [oid1, oid2], found)
    expect([...found]).toEqual([oid2])

    // Fail-closed on missing object / trailing bytes
    expect(() =>
      parseCatFileBatchPointers(Buffer.from(`${oid1} missing\n`, 'utf8'), [oid1], new Set())
    ).toThrow(/Unexpected git cat-file --batch header/)
    expect(() =>
      parseCatFileBatchPointers(
        Buffer.concat([batchStdout, Buffer.from('extra', 'utf8')]),
        [oid1, oid2],
        new Set()
      )
    ).toThrow(/Unexpected trailing bytes/)
  })
})
