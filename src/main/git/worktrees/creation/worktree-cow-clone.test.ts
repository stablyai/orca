import { execFile } from 'node:child_process'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { supportsGitHookRun } from './git-hook-run-support'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import {
  orcadArtifactFilenames,
  orcadTargetShipsWorktreeCowClone
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadStandaloneTargetNativeArtifacts } from '../../../../shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts'
import { addWorktree } from './worktree-add'
import {
  _setWorktreeCowHelperPathForTests,
  cloneWorktreeWithCowHelper,
  isCowHelperSupportedPlatform,
  probeCowSupport,
  resolveWorktreeCowHelperPath
} from './worktree-cow-clone-helper'
import {
  _resetCowTemplatesForTests,
  ensureCowTemplateForRepo,
  getReadyCowTemplate
} from './worktree-cow-template'

const execFileAsync = promisify(execFile)

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout
}

async function initRepo(
  dir: string,
  extraInitArgs: string[] = []
): Promise<{ firstOid: string; headOid: string }> {
  await mkdir(dir, { recursive: true })
  // Avoid `git init -b` (Git 2.28+) so fixtures work on the Git 2.25 baseline.
  await git(dir, 'init', ...extraInitArgs)
  await git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(dir, 'config', 'user.email', 'cow-test@orca.test')
  await git(dir, 'config', 'user.name', 'Orca CoW Test')
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'README.md'), 'v1\n')
  await writeFile(join(dir, 'src', 'run.sh'), '#!/bin/sh\necho ok\n')
  await chmod(join(dir, 'src', 'run.sh'), 0o755)
  await symlink('README.md', join(dir, 'README.link'))
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-m', 'first')
  const firstOid = (await git(dir, 'rev-parse', 'HEAD')).trim()

  await writeFile(join(dir, 'README.md'), 'v2\n')
  await writeFile(join(dir, 'src', 'second.txt'), 'second\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-m', 'second')
  const headOid = (await git(dir, 'rev-parse', 'HEAD')).trim()
  return { firstOid, headOid }
}

const describeCow = isCowHelperSupportedPlatform() ? describe : describe.skip

describeCow('worktree CoW clone helper and template engine', () => {
  let root: string
  let tempBuildDir: string | null = null

  beforeAll(async () => {
    if ((await resolveWorktreeCowHelperPath()) !== null) {
      return
    }
    // Compile the C helper on demand when running unit tests without a prior native build step.
    tempBuildDir = await mkdtemp(join(tmpdir(), 'orca-cow-helper-build-'))
    const srcPath = resolve(__dirname, '../../../../../native/worktree-cow-clone/main.c')
    const outPath = join(tempBuildDir, 'orca-worktree-cow-clone')
    const compiler = process.platform === 'darwin' ? 'clang' : 'cc'
    await execFileAsync(compiler, ['-O2', '-std=c11', '-pthread', srcPath, '-o', outPath])
    _setWorktreeCowHelperPathForTests(outPath)
  })

  afterAll(async () => {
    if (tempBuildDir) {
      _setWorktreeCowHelperPathForTests(null)
      await rm(tempBuildDir, { recursive: true, force: true })
    }
  })

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-cow-test-'))
  })

  afterEach(async () => {
    await _resetCowTemplatesForTests()
    await rm(root, { recursive: true, force: true })
  })

  it('seeds clean, isolated SHA-1 and SHA-256 worktrees from a CoW template (including diverged commits, tag/branch disambiguation, and post-checkout hooks)', async () => {
    expect(await resolveWorktreeCowHelperPath()).not.toBeNull()
    if ((await probeCowSupport(root, root)) === null) {
      return
    }

    for (const [label, extraInit] of [
      ['sha1', []],
      ['sha256', ['--object-format=sha256']]
    ] as const) {
      const repoDir = join(root, `repo-${label}`)
      const wtsDir = join(root, `wts-${label}`)
      await mkdir(wtsDir, { recursive: true })
      const { firstOid, headOid } = await initRepo(repoDir, [...extraInit])

      // Install a post-checkout hook to verify CoW add still invokes it with expected args.
      const hookLog = join(root, `hook-${label}.log`)
      const hookPath = join(repoDir, '.git', 'hooks', 'post-checkout')
      await writeFile(hookPath, `#!/bin/sh\necho "$1 $2 $3" >> "${hookLog}"\n`)
      await chmod(hookPath, 0o755)

      const armed = await ensureCowTemplateForRepo(repoDir, wtsDir, 'main')
      expect(armed).toBe(true)
      const template = getReadyCowTemplate(repoDir, wtsDir)
      expect(template).not.toBeNull()

      // 1. Exact HEAD match via CoW
      const wt1 = join(wtsDir, 'wt-head')
      await addWorktree(repoDir, wt1, 'feat/head', 'main')
      expect((await git(wt1, 'status', '--porcelain')).trim()).toBe('')
      expect((await git(wt1, 'rev-parse', 'HEAD')).trim()).toBe(headOid)
      expect((await lstat(join(wt1, 'README.link'))).isSymbolicLink()).toBe(true)
      expect(((await lstat(join(wt1, 'src', 'run.sh'))).mode & 0o111) !== 0).toBe(true)

      // Writes to the cloned worktree must stay private and never mutate the template.
      await writeFile(join(wt1, 'README.md'), 'edited-in-wt1\n')
      expect(await readFile(join(template!.templatePath, 'README.md'), 'utf8')).toBe('v2\n')

      // 2. Diverged commit via CoW + delta reset
      const wt2 = join(wtsDir, 'wt-old')
      await addWorktree(repoDir, wt2, 'feat/old', firstOid)
      expect((await git(wt2, 'status', '--porcelain')).trim()).toBe('')
      expect((await git(wt2, 'rev-parse', 'HEAD')).trim()).toBe(firstOid)
      expect(await readFile(join(wt2, 'README.md'), 'utf8')).toBe('v1\n')

      // 3. Existing branch sharing a name with a tag at a different commit must preserve the branch tip.
      await git(repoDir, 'tag', 'ambiguous-ref', firstOid)
      await git(repoDir, 'branch', 'ambiguous-ref', headOid)
      const wt3 = join(wtsDir, 'wt-ambiguous')
      await addWorktree(repoDir, wt3, 'ambiguous-ref', undefined, false, false, {
        checkoutExistingBranch: true
      })
      expect((await git(wt3, 'status', '--porcelain')).trim()).toBe('')
      expect((await git(wt3, 'symbolic-ref', 'HEAD')).trim()).toBe('refs/heads/ambiguous-ref')
      expect((await git(wt3, 'rev-parse', 'HEAD')).trim()).toBe(headOid)
      expect((await git(repoDir, 'rev-parse', 'refs/heads/ambiguous-ref')).trim()).toBe(headOid)

      // Verify post-checkout hook ran for all three CoW-created worktrees.
      const hookLines = (await readFile(hookLog, 'utf8')).trim().split('\n')
      expect(hookLines).toHaveLength(3)
      const nullOid = '0'.repeat(headOid.length)
      expect(hookLines[0]).toBe(`${nullOid} ${headOid} 1`)
      expect(hookLines[1]).toBe(`${nullOid} ${firstOid} 1`)
      expect(hookLines[2]).toBe(`${nullOid} ${headOid} 1`)
    }
  })

  it('fails closed and cleans up dstDir on initialized submodules, tampered template files, UNTR extensions, and existing targets', async () => {
    expect(await resolveWorktreeCowHelperPath()).not.toBeNull()
    if ((await probeCowSupport(root, root)) === null) {
      return
    }

    // Submodule repo
    const subOrigin = join(root, 'sub-origin')
    await initRepo(subOrigin)
    const parentRepo = join(root, 'parent-repo')
    await initRepo(parentRepo)
    await git(parentRepo, '-c', 'protocol.file.allow=always', 'submodule', 'add', subOrigin, 'sub')
    await git(parentRepo, 'commit', '-m', 'add submodule')

    const tmplWithSub = join(root, 'tmpl-sub')
    await git(parentRepo, 'worktree', 'add', '--detach', tmplWithSub, 'HEAD')
    await git(tmplWithSub, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init')
    const tmplSubGitDir = resolve(
      tmplWithSub,
      (await readFile(join(tmplWithSub, '.git'), 'utf8')).replace(/^gitdir:\s*/, '').trim()
    )

    // Initialized submodule must be rejected BEFORE cloning (leaving dstDir absent).
    const dstSub = join(root, 'dst-sub')
    const subOutcome = await cloneWorktreeWithCowHelper({
      templateDir: tmplWithSub,
      dstDir: dstSub,
      gitFileContent: 'gitdir: /nonexistent\n',
      srcIndex: join(tmplSubGitDir, 'index'),
      dstIndex: join(root, 'dst-sub-index')
    })
    expect(subOutcome).toBe('index-unsupported')
    await expect(lstat(dstSub)).rejects.toThrow()

    // Tampered file in template must fail verification and clean up dstDir (all-or-nothing).
    const cleanRepo = join(root, 'clean-repo')
    await initRepo(cleanRepo)
    const cleanTmpl = join(root, 'clean-tmpl')
    await git(cleanRepo, 'worktree', 'add', '--detach', cleanTmpl, 'HEAD')
    const cleanTmplGitDir = resolve(
      cleanTmpl,
      (await readFile(join(cleanTmpl, '.git'), 'utf8')).replace(/^gitdir:\s*/, '').trim()
    )
    await writeFile(join(cleanTmpl, 'README.md'), 'tampered-different-length!\n')
    const dstTampered = join(root, 'dst-tampered')
    const tamperedOutcome = await cloneWorktreeWithCowHelper({
      templateDir: cleanTmpl,
      dstDir: dstTampered,
      gitFileContent: 'gitdir: /nonexistent\n',
      srcIndex: join(cleanTmplGitDir, 'index'),
      dstIndex: join(root, 'dst-tampered-index')
    })
    expect(tamperedOutcome).toBe('index-unsupported')
    await expect(lstat(dstTampered)).rejects.toThrow()

    // Index with UNTR untracked-cache extension must be rejected cleanly before cloning.
    await git(cleanTmpl, 'checkout', '--', 'README.md')
    await git(cleanTmpl, 'update-index', '--untracked-cache')
    await git(cleanTmpl, 'status')
    const untrRaw = await readFile(join(cleanTmplGitDir, 'index'))
    expect(untrRaw.includes(Buffer.from('UNTR'))).toBe(true)
    const dstUntr = join(root, 'dst-untr')
    const untrOutcome = await cloneWorktreeWithCowHelper({
      templateDir: cleanTmpl,
      dstDir: dstUntr,
      gitFileContent: 'gitdir: /nonexistent\n',
      srcIndex: join(cleanTmplGitDir, 'index'),
      dstIndex: join(root, 'dst-untr-index')
    })
    expect(untrOutcome).toBe('index-unsupported')
    await expect(lstat(dstUntr)).rejects.toThrow()

    // Existing dstDir must return 'exists' and preserve its contents untouched.
    await git(cleanTmpl, 'update-index', '--no-untracked-cache')
    const existingDst = join(root, 'existing-dst')
    await mkdir(existingDst)
    await writeFile(join(existingDst, 'keep.txt'), 'preserve-me')
    const existsOutcome = await cloneWorktreeWithCowHelper({
      templateDir: cleanTmpl,
      dstDir: existingDst,
      gitFileContent: 'gitdir: /nonexistent\n',
      srcIndex: join(cleanTmplGitDir, 'index'),
      dstIndex: join(root, 'dst-exists-index')
    })
    expect(existsOutcome).toBe('exists')
    expect(await readFile(join(existingDst, 'keep.txt'), 'utf8')).toBe('preserve-me')

    // Same-length tampered symlink must fail cryptographic OID check and clean up dstDir.
    await unlink(join(cleanTmpl, 'README.link'))
    await symlink('EVILME.md', join(cleanTmpl, 'README.link'))
    const dstBadLink = join(root, 'dst-bad-link')
    const badLinkOutcome = await cloneWorktreeWithCowHelper({
      templateDir: cleanTmpl,
      dstDir: dstBadLink,
      gitFileContent: 'gitdir: /nonexistent\n',
      srcIndex: join(cleanTmplGitDir, 'index'),
      dstIndex: join(root, 'dst-bad-link-index')
    })
    expect(badLinkOutcome).toBe('index-unsupported')
    await expect(lstat(dstBadLink)).rejects.toThrow()
    await git(cleanTmpl, 'checkout', '--', 'README.link')

    // Corrupted source index checksum must be rejected before cloning.
    const rawIdx = Buffer.from(await readFile(join(cleanTmplGitDir, 'index')))
    rawIdx[rawIdx.length - 1] ^= 1
    const badIdxPath = join(root, 'bad-checksum-index')
    await writeFile(badIdxPath, rawIdx)
    const dstBadIdx = join(root, 'dst-bad-idx')
    const badIdxOutcome = await cloneWorktreeWithCowHelper({
      templateDir: cleanTmpl,
      dstDir: dstBadIdx,
      gitFileContent: 'gitdir: /nonexistent\n',
      srcIndex: badIdxPath,
      dstIndex: join(root, 'dst-bad-idx-out')
    })
    expect(badIdxOutcome).toBe('index-unsupported')
    await expect(lstat(dstBadIdx)).rejects.toThrow()

    // Existing dst_index.lock must not be bypassed or clobbered.
    const lockedIdxOut = join(root, 'locked-index')
    await writeFile(`${lockedIdxOut}.lock`, 'held-by-git')
    await expect(
      cloneWorktreeWithCowHelper({
        templateDir: cleanTmpl,
        dstDir: join(root, 'dst-locked-idx'),
        gitFileContent: 'gitdir: /nonexistent\n',
        srcIndex: join(cleanTmplGitDir, 'index'),
        dstIndex: lockedIdxOut
      })
    ).rejects.toThrow()
    expect(await readFile(`${lockedIdxOut}.lock`, 'utf8')).toBe('held-by-git')
    await expect(lstat(lockedIdxOut)).rejects.toThrow()

    // Temporary sparseCheckout eligibility failure must not pin a dead template entry,
    // and repo config changes (e.g. core.autocrlf) must invalidate a cached template.
    const cfgRepo = join(root, 'cfg-repo')
    const cfgWts = join(root, 'cfg-wts')
    await mkdir(cfgWts, { recursive: true })
    await initRepo(cfgRepo)
    await git(cfgRepo, 'config', 'core.sparseCheckout', 'true')
    expect(await ensureCowTemplateForRepo(cfgRepo, cfgWts, 'main')).toBe(false)
    await git(cfgRepo, 'config', 'core.sparseCheckout', 'false')
    expect(await ensureCowTemplateForRepo(cfgRepo, cfgWts, 'main')).toBe(true)
    await git(cfgRepo, 'config', 'core.autocrlf', 'true')
    const cfgWt = join(cfgWts, 'wt-crlf')
    await addWorktree(cfgRepo, cfgWt, 'feat/crlf', 'main')
    expect(await readFile(join(cfgWt, 'README.md'), 'utf8')).toBe('v2\r\n')
    if (await supportsGitHookRun(cfgRepo)) {
      expect(getReadyCowTemplate(cfgRepo, cfgWts)).toBeNull()
    }
  })

  it('checks out under the target branch config and retires the template', async () => {
    if ((await probeCowSupport(root, root)) === null) {
      return
    }
    const repoDir = join(root, 'onbranch-repo')
    const wtsDir = join(root, 'onbranch-wts')
    await mkdir(wtsDir, { recursive: true })
    await initRepo(repoDir)
    expect(await ensureCowTemplateForRepo(repoDir, wtsDir, 'main')).toBe(true)

    await writeFile(join(repoDir, '.git', 'feature.conf'), '[core]\n\tautocrlf = true\n')
    await git(repoDir, 'config', 'includeIf.onbranch:feature-*.path', 'feature.conf')
    const featureWt = join(wtsDir, 'wt-feature')
    await addWorktree(repoDir, featureWt, 'feature-crlf', 'main')
    expect(await readFile(join(featureWt, 'README.md'), 'utf8')).toBe('v2\r\n')
    if (await supportsGitHookRun(repoDir)) {
      expect(getReadyCowTemplate(repoDir, wtsDir)).toBeNull()
    }
  })
})

// A server without the helper still creates worktrees, just by a full checkout each time.
describeCow('worktree CoW clone helper on a packaged server', () => {
  it('is found at the path Linux glibc servers ship it', async () => {
    const shipped = 'bin/orca-worktree-cow-clone'
    for (const target of ['linux-x64-glibc', 'linux-arm64-glibc']) {
      expect(orcadTargetShipsWorktreeCowClone(target)).toBe(true)
      expect(orcadArtifactFilenames(target, [])).toContain(shipped)
      expect(orcadStandaloneTargetNativeArtifacts(target)).toContain(shipped)
    }
    const installRoot = await mkdtemp(join(tmpdir(), 'orca-cow-server-'))
    const previous = hasAppEnvironment() ? getAppEnvironment() : null
    try {
      setAppEnvironment({
        getPath: () => installRoot,
        getAppPath: () => installRoot,
        getVersion: () => '0.0.0',
        isPackaged: () => true,
        onWillQuit: () => {},
        exit: () => {},
        getAppMetrics: () => []
      })
      _setWorktreeCowHelperPathForTests(null)
      expect(await resolveWorktreeCowHelperPath()).toBeNull()

      await mkdir(join(installRoot, 'bin'))
      await writeFile(join(installRoot, shipped), '')
      await chmod(join(installRoot, shipped), 0o755)
      _setWorktreeCowHelperPathForTests(null)
      expect(await resolveWorktreeCowHelperPath()).toBe(join(installRoot, shipped))
    } finally {
      if (previous) {
        setAppEnvironment(previous)
      } else {
        Reflect.deleteProperty(globalThis, Symbol.for('orca.host.appEnvironment'))
      }
      _setWorktreeCowHelperPathForTests(null)
      await rm(installRoot, { recursive: true, force: true })
    }
  })
})
