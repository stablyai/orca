import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  shutdownGitCatFileBatchPool,
  terminateAllGitCatFileBatchWorkers,
  tryReadGitBlobFromBatchPool,
  withGitCatFileBatchPoolSuspended
} from './git-cat-file-batch-pool'
import { GitCatFileBatchParser } from './git-cat-file-batch-framing'
import { findTextconvDriver } from './textconv-driver'
import { parseStampedGitConfigList } from '../input-stamps/stamped-git-config-parser'
import { findEnclosingGitDir } from '../resolve-git-dir'
import { parseIncludedConfigPaths } from '../../../github/repositories/local-git-config-include-parser'
import {
  _resetRemoteVerboseCache,
  readCachedRemoteVerbose
} from '../../remotes/remote-verbose-cache'
import {
  _resetDefaultBaseRefCache,
  readDefaultBaseRefWithLocalGit
} from '../../refs/resolution/repo-default-base-ref'

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    ...(env ? { env } : {})
  }).trim()
}

function advancePastRacyMargin(): void {
  vi.setSystemTime(Math.max(Date.now(), vi.getRealSystemTime()) + 5_000)
}

describe('git-cat-file-batch-pool & git read-cache invalidation invariants', () => {
  const dirs: string[] = []

  afterEach(async () => {
    vi.useRealTimers()
    await terminateAllGitCatFileBatchWorkers()
    shutdownGitCatFileBatchPool()
    _resetRemoteVerboseCache()
    _resetDefaultBaseRefCache()
    vi.unstubAllEnvs()
    while (dirs.length > 0) {
      const dir = dirs.pop()
      if (dir) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('reads exact bytes across main/linked worktrees and subdirectories, handles aborts and racy/settled index updates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-batch-pool-'))
    dirs.push(dir)
    git(dir, ['init', '-b', 'main'])
    git(dir, ['config', 'user.email', 'test@orca.test'])
    git(dir, ['config', 'user.name', 'Test'])

    const binBytes = Buffer.from([0x00, 0x01, 0x0a, 0x0d, 0xff, 0x42])
    mkdirSync(join(dir, 'nested'), { recursive: true })
    writeFileSync(join(dir, 'with space.txt'), 'v1-content\n')
    writeFileSync(join(dir, 'nested', 'empty.txt'), '')
    writeFileSync(join(dir, 'raw.bin'), binBytes)
    writeFileSync(join(dir, 'big.txt'), 'x'.repeat(2048))
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'init'])
    const headOid = git(dir, ['rev-parse', 'HEAD'])

    // Subdirectory cwd resolves enclosing commondir for immutable reads, including 0-byte blobs.
    const emptyRes = await tryReadGitBlobFromBatchPool({
      worktreePath: join(dir, 'nested'),
      oid: headOid,
      spec: `${headOid}^{tree}:nested/empty.txt`,
      maxBytes: 1024,
      options: {}
    })
    expect(emptyRes.kind).toBe('blob')
    if (emptyRes.kind === 'blob') {
      expect(emptyRes.buffer.length).toBe(0)
    }

    const binRes = await tryReadGitBlobFromBatchPool({
      worktreePath: dir,
      oid: headOid,
      spec: `${headOid}^{tree}:raw.bin`,
      maxBytes: 1024,
      options: {}
    })
    expect(binRes.kind).toBe('blob')
    if (binRes.kind === 'blob') {
      expect(binRes.buffer.equals(binBytes)).toBe(true)
    }

    // Missing path, non-blob (tree), and oversized blob must not poison subsequent reads.
    expect(
      (
        await tryReadGitBlobFromBatchPool({
          worktreePath: dir,
          oid: headOid,
          spec: `${headOid}^{tree}:does-not-exist.txt`,
          maxBytes: 1024,
          options: {}
        })
      ).kind
    ).toBe('fallback')
    expect(
      (
        await tryReadGitBlobFromBatchPool({
          worktreePath: dir,
          oid: headOid,
          spec: `${headOid}^{tree}`,
          maxBytes: 1024,
          options: {}
        })
      ).kind
    ).toBe('fallback')
    expect(
      (
        await tryReadGitBlobFromBatchPool({
          worktreePath: dir,
          oid: headOid,
          spec: `${headOid}^{tree}:big.txt`,
          maxBytes: 512,
          options: {}
        })
      ).kind
    ).toBe('too-large')

    // Linked worktree reads via --git-dir work identically.
    const linkedDir = mkdtempSync(join(tmpdir(), 'orca-batch-linked-'))
    dirs.push(linkedDir)
    const linkedCheckout = join(linkedDir, 'wt')
    git(dir, ['worktree', 'add', '-b', 'wt-branch', linkedCheckout])
    const linkedRes = await tryReadGitBlobFromBatchPool({
      worktreePath: linkedCheckout,
      oid: headOid,
      spec: `${headOid}^{tree}:with space.txt`,
      maxBytes: 1024,
      options: {}
    })
    expect(linkedRes.kind).toBe('blob')
    if (linkedRes.kind === 'blob') {
      expect(linkedRes.buffer.toString('utf8')).toBe('v1-content\n')
    }

    // Fresh (<2s) index falls back safely so same-tick external writes can never serve stale blobs.
    // Anchor fake clock directly to the index timestamp so slow CI runners cannot settle it early.
    const indexStat = statSync(join(dir, '.git', 'index'))
    const indexNewestMs = Math.max(indexStat.mtimeMs, indexStat.ctimeMs)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(indexNewestMs + 500)
    const freshIdx = await tryReadGitBlobFromBatchPool({
      worktreePath: dir,
      oid: undefined,
      spec: ':with space.txt',
      maxBytes: 1024,
      options: {}
    })
    expect(freshIdx.kind).toBe('fallback')

    // Settled (>=2s) index pools and immediately sees subsequent staged changes after re-stamp.
    vi.setSystemTime(indexNewestMs + 5_000)
    const settledV1 = await tryReadGitBlobFromBatchPool({
      worktreePath: dir,
      oid: undefined,
      spec: ':with space.txt',
      maxBytes: 1024,
      options: {}
    })
    expect(settledV1).toEqual({ kind: 'blob', buffer: Buffer.from('v1-content\n') })

    writeFileSync(join(dir, 'with space.txt'), 'v2-staged-immediately\n')
    git(dir, ['add', 'with space.txt'])
    advancePastRacyMargin()
    const settledV2 = await tryReadGitBlobFromBatchPool({
      worktreePath: dir,
      oid: undefined,
      spec: ':with space.txt',
      maxBytes: 1024,
      options: {}
    })
    expect(settledV2).toEqual({ kind: 'blob', buffer: Buffer.from('v2-staged-immediately\n') })

    // Aborted request resolves cleanly to fallback without throwing or wedging the pool.
    const controller = new AbortController()
    controller.abort()
    expect(
      (
        await tryReadGitBlobFromBatchPool({
          worktreePath: dir,
          oid: headOid,
          spec: `${headOid}^{tree}:with space.txt`,
          maxBytes: 1024,
          options: { signal: controller.signal }
        })
      ).kind
    ).toBe('fallback')

    // Suspension scope drains live workers and forces fallback until exit.
    await withGitCatFileBatchPoolSuspended(async () => {
      const suspended = await tryReadGitBlobFromBatchPool({
        worktreePath: dir,
        oid: headOid,
        spec: `${headOid}^{tree}:with space.txt`,
        maxBytes: 1024,
        options: {}
      })
      expect(suspended.kind).toBe('fallback')
    })

    // Dubious ownership (safe.directory) and relocating GIT_DIR env must refuse --git-dir pooling.
    // Isolate from runner /etc/gitconfig (`safe.directory = *`) and user global gitconfig.
    const emptyGlobalCfg = join(dir, 'empty-global.gitconfig')
    writeFileSync(emptyGlobalCfg, '')
    vi.stubEnv('GIT_CONFIG_GLOBAL', emptyGlobalCfg)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
    expect(
      (
        await tryReadGitBlobFromBatchPool({
          worktreePath: dir,
          oid: headOid,
          spec: `${headOid}^{tree}:with space.txt`,
          maxBytes: 1024,
          options: {}
        })
      ).kind
    ).toBe('fallback')
    vi.unstubAllEnvs()

    vi.stubEnv('GIT_DIR', join(dir, '.git'))
    expect(
      (
        await tryReadGitBlobFromBatchPool({
          worktreePath: dir,
          oid: headOid,
          spec: `${headOid}^{tree}:with space.txt`,
          maxBytes: 1024,
          options: {}
        })
      ).kind
    ).toBe('fallback')
    vi.unstubAllEnvs()

    // Pooled index reads pass -c core.fsmonitor=false so hooks never execute against tmpdir().
    if (process.platform !== 'win32') {
      const markerPath = join(dir, 'fsmonitor-ran.marker')
      const hookPath = join(dir, 'fsmonitor-hook.sh')
      writeFileSync(hookPath, `#!/bin/sh\necho ran > "${markerPath}"\nexit 0\n`)
      chmodSync(hookPath, 0o755)
      git(dir, ['config', 'core.fsmonitor', hookPath])
      vi.useFakeTimers({ shouldAdvanceTime: true })
      advancePastRacyMargin()
      const idxWithHook = await tryReadGitBlobFromBatchPool({
        worktreePath: dir,
        oid: undefined,
        spec: ':with space.txt',
        maxBytes: 1024,
        options: {}
      })
      expect(idxWithHook.kind).toBe('blob')
      expect(existsSync(markerPath)).toBe(false)
      vi.useRealTimers()
    }

    // findEnclosingGitDir handles bare repos and broken .git markers safely.
    const bareDir = join(dir, 'nested-bare.git')
    git(dir, ['init', '--bare', bareDir])
    const foundBare = await findEnclosingGitDir(bareDir)
    expect(foundBare?.gitDir.endsWith('nested-bare.git')).toBe(true)

    const brokenDir = join(dir, 'broken-checkout')
    mkdirSync(brokenDir, { recursive: true })
    writeFileSync(join(brokenDir, '.git'), 'gitdir: /nonexistent/broken/gitdir\n')
    expect(await findEnclosingGitDir(brokenDir)).toBeNull()

    // Replacement refs (refs/replace/*) must cause fixed-OID pooling to fall back so replacement bytes are never bypassed.
    const replacementFile = join(dir, 'replacement.tmp')
    writeFileSync(replacementFile, 'replaced-content\n')
    const replacementBlobOid = git(dir, ['hash-object', '-w', replacementFile])
    const origBlobOid = git(dir, ['rev-parse', `${headOid}:with space.txt`])
    git(dir, ['replace', origBlobOid, replacementBlobOid])
    expect(
      (
        await tryReadGitBlobFromBatchPool({
          worktreePath: dir,
          oid: headOid,
          spec: `${headOid}^{tree}:with space.txt`,
          maxBytes: 1024,
          options: {}
        })
      ).kind
    ).toBe('fallback')
  })

  it.skipIf(process.platform === 'win32')(
    'findEnclosingGitDir resolves symlinked subdirectories from their physical path',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-batch-symlink-repo-'))
      const outsideDir = mkdtempSync(join(tmpdir(), 'orca-outside-target-'))
      dirs.push(dir, outsideDir)
      git(dir, ['init', '-b', 'main'])
      const linkDir = join(dir, 'symlink-to-outside')
      symlinkSync(outsideDir, linkDir, 'dir')
      expect(await findEnclosingGitDir(linkDir)).toBeNull()
    }
  )

  it('parses split-chunk frames, status tokens, oversized non-blobs, and strict header desyncs', () => {
    const parser = new GitCatFileBatchParser()
    const oid = '0123456789abcdef0123456789abcdef01234567'

    // Split across header newline, mid-body, and trailing newline boundary.
    parser.push(Buffer.from(`${oid} bl`))
    expect(parser.step(1024)).toEqual({ kind: 'need-more' })
    parser.push(Buffer.from('ob 4\nab'))
    expect(parser.step(1024)).toEqual({ kind: 'need-more' })
    parser.push(Buffer.from('cd'))
    expect(parser.step(1024)).toEqual({ kind: 'need-more' })
    parser.push(Buffer.from('\n'))
    expect(parser.step(1024)).toEqual({
      kind: 'resolved',
      outcome: { kind: 'blob', buffer: Buffer.from('abcd') }
    })
    expect(parser.hasBufferedBytes).toBe(false)

    // Status lines (submodule, excluded, ambiguous, missing) + 0-byte blob.
    parser.push(
      Buffer.from(
        `${oid} submodule\n${oid} excluded\ndeadbeef ambiguous\ndeadbeef missing\n${oid} blob 0\n\n`
      )
    )
    expect(parser.step(1024)).toEqual({ kind: 'resolved', outcome: { kind: 'fallback' } })
    expect(parser.step(1024)).toEqual({ kind: 'resolved', outcome: { kind: 'fallback' } })
    expect(parser.step(1024)).toEqual({ kind: 'resolved', outcome: { kind: 'fallback' } })
    expect(parser.step(1024)).toEqual({ kind: 'resolved', outcome: { kind: 'fallback' } })
    expect(parser.step(1024)).toEqual({
      kind: 'resolved',
      outcome: { kind: 'blob', buffer: Buffer.alloc(0) }
    })

    // Config include parser joins continuations outside comments, preserves quoted #, and rejects ~user/ paths.
    const includeBaseDir = resolve('/repo')
    const continued = parseIncludedConfigPaths(
      '[include]\n# comment \\\n\tpath = remote\\\n-config\n; trailing \\\r\n\tpath = "dir#1/extra\\\n.conf"\n',
      includeBaseDir
    )
    expect(continued.paths).toEqual([
      resolve(includeBaseDir, 'remote-config'),
      resolve(includeBaseDir, 'dir#1/extra.conf')
    ])
    expect(() =>
      parseIncludedConfigPaths('[include]\n\tpath = ~alice/git-remotes.conf\n', includeBaseDir)
    ).toThrow(/named-user tilde/)

    // Oversized non-blob aborts worker with fallback (not too-large).
    parser.push(Buffer.from(`${oid} tree 9999\n`))
    expect(parser.step(128)).toEqual({ kind: 'too-large-abort', outcome: { kind: 'fallback' } })

    // Strict header checks reject non-hex OID, unknown object type, trailing size garbage, and >8KB headers.
    for (const badHeader of [
      'not-a-valid-oid blob 3\n',
      `${oid} bogus 3\n`,
      `${oid} blob 10foo\n`,
      `${'a'.repeat(9000)}\n`
    ]) {
      const badParser = new GitCatFileBatchParser()
      badParser.push(Buffer.from(badHeader))
      expect(badParser.step(1024)).toEqual({ kind: 'desync' })
    }
  })

  it('invalidates warm textconv, global insteadOf remote-verbose, and custom origin/HEAD default-base caches', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-git-cache-inv-'))
    const globalCfg = join(dir, 'global.gitconfig')
    dirs.push(dir)
    writeFileSync(globalCfg, '')
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalCfg)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')

    git(dir, ['init', '-b', 'main'])
    git(dir, ['config', 'user.email', 'test@orca.test'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, '.gitattributes'), '*.secret diff=MyConv\n')
    writeFileSync(join(dir, 'a.secret'), 'hello\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'init'])

    // Verify case-sensitive driver parsing, empty-value unset, and bare-valueless key rejection.
    const parsed = parseStampedGitConfigList(
      [
        'file:.git/config',
        'diff.MyConv.textconv\ncat',
        'file:.git/config',
        'diff.Cleared.textconv\ncat',
        'file:.git/config',
        'diff.Cleared.textconv\n',
        'file:.git/config',
        'diff.Bare.textconv',
        'file:.git/config',
        'filter.Smudged.smudge\ncat',
        'file:.git/config',
        'filter.Smudged.smudge\n',
        'file:.git/config',
        'filter.Proc.process\ncat',
        'file:.git/config',
        'filter.CleanOnly.clean\ncat',
        ''
      ].join('\0'),
      { hostWorktreePath: dir, gitDir: join(dir, '.git') }
    )
    expect([...parsed.diffTextconvDrivers]).toEqual(['MyConv'])
    // Only the checkout half counts, and a cleared command stops counting.
    expect([...parsed.checkoutFilterDrivers]).toEqual(['Proc'])

    // Advance clock >2s past config mtime/ctime to exercise warm stamped cache hits and invalidation.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    advancePastRacyMargin()
    expect(await findTextconvDriver(dir, 'a.secret')).toBeNull()
    expect(await findTextconvDriver(dir, 'a.secret')).toBeNull()
    git(dir, ['config', 'diff.MyConv.textconv', 'cat'])
    expect(await findTextconvDriver(dir, 'a.secret')).toBe('MyConv')
    git(dir, ['config', '--unset', 'diff.MyConv.textconv'])
    expect(await findTextconvDriver(dir, 'a.secret')).toBeNull()

    // Real-timer (<2s) same-byte-length global insteadOf rewrite exercises the SHA-256 racy-write hash path.
    vi.useRealTimers()
    git(dir, ['remote', 'add', 'origin', 'https://github.com/stablyai/example.git'])
    writeFileSync(globalCfg, '[url "ssh://git@alpha.test/"]\n\tinsteadOf = https://github.com/\n')
    const beforeInsteadOf = await readCachedRemoteVerbose(dir)
    expect(beforeInsteadOf).toContain('ssh://git@alpha.test/stablyai/example.git')
    writeFileSync(globalCfg, '[url "ssh://git@bravo.test/"]\n\tinsteadOf = https://github.com/\n')
    const afterInsteadOf = await readCachedRemoteVerbose(dir)
    expect(afterInsteadOf).toContain('ssh://git@bravo.test/stablyai/example.git')

    // Custom origin/HEAD target (e.g. origin/develop) creation and deletion must invalidate default-base cache.
    git(dir, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop'])
    expect(await readDefaultBaseRefWithLocalGit({ cwd: dir })).toBe('main')
    git(dir, ['update-ref', 'refs/remotes/origin/develop', 'HEAD'])
    expect(await readDefaultBaseRefWithLocalGit({ cwd: dir })).toBe('origin/develop')
    git(dir, ['update-ref', '-d', 'refs/remotes/origin/develop'])
    expect(await readDefaultBaseRefWithLocalGit({ cwd: dir })).toBe('main')
  })
})
