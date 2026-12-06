import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { shutdownGitCatFileBatchPool, tryReadGitBlobFromBatchPool } from './git-cat-file-batch-pool'
import { GitCatFileBatchParser } from './git-cat-file-batch-framing'
import { hasTextconvDriver } from './textconv-driver'
import {
  _resetRemoteVerboseCache,
  readCachedRemoteVerbose
} from '../../remotes/remote-verbose-cache'
import {
  _resetDefaultBaseRefCache,
  readDefaultBaseRefWithLocalGit
} from '../../refs/resolution/repo-default-base-ref'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

describe('git-cat-file-batch-pool & git read-cache invalidation invariants', () => {
  const dirs: string[] = []

  afterEach(() => {
    shutdownGitCatFileBatchPool()
    _resetRemoteVerboseCache()
    _resetDefaultBaseRefCache()
    while (dirs.length > 0) {
      const dir = dirs.pop()
      if (dir) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('reads exact bytes, handles missing/tree/oversized specs, and never serves stale index blobs after git add', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-batch-pool-'))
    dirs.push(dir)
    git(dir, ['init', '-b', 'main'])
    git(dir, ['config', 'user.email', 'test@orca.test'])
    git(dir, ['config', 'user.name', 'Test'])

    const binBytes = Buffer.from([0x00, 0x01, 0x0a, 0x0d, 0xff, 0x42])
    writeFileSync(join(dir, 'with space.txt'), 'v1-content\n')
    writeFileSync(join(dir, 'raw.bin'), binBytes)
    writeFileSync(join(dir, 'big.txt'), 'x'.repeat(2048))
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'init'])
    const headOid = git(dir, ['rev-parse', 'HEAD'])

    const textRes = await tryReadGitBlobFromBatchPool({
      worktreePath: dir,
      oid: headOid,
      spec: `${headOid}^{tree}:with space.txt`,
      maxBytes: 1024,
      options: {}
    })
    expect(textRes.kind).toBe('blob')
    if (textRes.kind === 'blob') {
      expect(textRes.buffer.toString('utf8')).toBe('v1-content\n')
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

    // Missing path and non-blob (tree) must return fallback without desynchronizing the worker.
    const missingRes = await tryReadGitBlobFromBatchPool({
      worktreePath: dir,
      oid: headOid,
      spec: `${headOid}^{tree}:does-not-exist.txt`,
      maxBytes: 1024,
      options: {}
    })
    expect(missingRes.kind).toBe('fallback')

    const treeRes = await tryReadGitBlobFromBatchPool({
      worktreePath: dir,
      oid: headOid,
      spec: `${headOid}^{tree}`,
      maxBytes: 1024,
      options: {}
    })
    expect(treeRes.kind).toBe('fallback')

    // Oversized blob returns too-large and discards worker cleanly; next read still succeeds.
    const bigRes = await tryReadGitBlobFromBatchPool({
      worktreePath: dir,
      oid: headOid,
      spec: `${headOid}^{tree}:big.txt`,
      maxBytes: 512,
      options: {}
    })
    expect(bigRes.kind).toBe('too-large')

    // Mutable index read must immediately see a new staged version even within the same second.
    const idxV1 = await tryReadGitBlobFromBatchPool({
      worktreePath: dir,
      oid: undefined,
      spec: ':with space.txt',
      maxBytes: 1024,
      options: {}
    })
    expect(idxV1.kind).toBe('blob')
    if (idxV1.kind === 'blob') {
      expect(idxV1.buffer.toString('utf8')).toBe('v1-content\n')
    }

    writeFileSync(join(dir, 'with space.txt'), 'v2-staged-immediately\n')
    git(dir, ['add', 'with space.txt'])

    const idxV2 = await tryReadGitBlobFromBatchPool({
      worktreePath: dir,
      oid: undefined,
      spec: ':with space.txt',
      maxBytes: 1024,
      options: {}
    })
    expect(idxV2.kind).toBe('blob')
    if (idxV2.kind === 'blob') {
      expect(idxV2.buffer.toString('utf8')).toBe('v2-staged-immediately\n')
    }
  })

  it('invalidates textconv driver, remote-verbose, and default-base caches when git config/refs change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-git-cache-inv-'))
    dirs.push(dir)
    git(dir, ['init', '-b', 'main'])
    git(dir, ['config', 'user.email', 'test@orca.test'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, '.gitattributes'), '*.secret diff=myconv\n')
    writeFileSync(join(dir, 'a.secret'), 'hello\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'init'])

    expect(await hasTextconvDriver(dir, 'a.secret')).toBe(false)
    git(dir, ['config', 'diff.myconv.textconv', 'cat'])
    expect(await hasTextconvDriver(dir, 'a.secret')).toBe(true)
    git(dir, ['config', '--unset', 'diff.myconv.textconv'])
    expect(await hasTextconvDriver(dir, 'a.secret')).toBe(false)

    expect(await readCachedRemoteVerbose(dir)).toBe('')
    git(dir, ['remote', 'add', 'origin', 'https://github.com/stablyai/example.git'])
    expect(await readCachedRemoteVerbose(dir)).toContain('https://github.com/stablyai/example.git')

    expect(await readDefaultBaseRefWithLocalGit({ cwd: dir })).toBe('main')
    git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
    expect(await readDefaultBaseRefWithLocalGit({ cwd: dir })).toBe('origin/main')

    // Parser must treat submodule/excluded status lines as clean fallbacks without desyncing.
    const parser = new GitCatFileBatchParser()
    parser.push(
      Buffer.from(
        '0123456789abcdef0123456789abcdef01234567 submodule\n' +
          'deadbeef missing\n' +
          '0123456789abcdef0123456789abcdef01234567 blob 3\nabc\n'
      )
    )
    expect(parser.step(1024)).toEqual({ kind: 'resolved', outcome: { kind: 'fallback' } })
    expect(parser.step(1024)).toEqual({ kind: 'resolved', outcome: { kind: 'fallback' } })
    const third = parser.step(1024)
    expect(third.kind).toBe('resolved')
    if (third.kind === 'resolved' && third.outcome.kind === 'blob') {
      expect(third.outcome.buffer.toString('utf8')).toBe('abc')
    }
  })
})
