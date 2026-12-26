import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fetchBundle, heldCommits, packCommits, shareBases } from './worker-transfer-git'
import {
  collectSendFiles,
  packFiles,
  TransferPathError,
  unpackFiles
} from './worker-transfer-files'
import {
  beginIncoming,
  discardStaged,
  openOutgoing,
  publishOutgoing,
  readStagedChunk,
  TransferTooLargeError,
  verifiedIncoming,
  writeIncomingChunk
} from './worker-transfer-staging'

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com'
}
const roots: string[] = []

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim()
}

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-worker-transfer-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Copies a staged pack chunk by chunk into a receive, as the coordinator does between hosts. */
async function relay(
  userData: string,
  packId: string,
  receiveId: string,
  pack: { bytes: number; sha256: string }
) {
  await beginIncoming(userData, receiveId, pack)
  let offset = 0
  while (offset < pack.bytes) {
    const chunk = await readStagedChunk(packId, offset)
    offset = (await writeIncomingChunk(receiveId, offset, chunk.contentBase64)).size
  }
  return verifiedIncoming(receiveId)
}

describe('worker transfer', () => {
  it('carries commits and a snapshot of uncommitted work to another clone, leaving the source untouched', async () => {
    const root = scratch()
    git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
    const source = join(root, 'source')
    git(root, 'clone', '-q', join(root, 'origin.git'), source)
    writeFileSync(join(source, 'a.txt'), 'base\n')
    git(source, 'add', '.')
    git(source, 'commit', '-qm', 'base')
    git(source, 'push', '-q', 'origin', 'HEAD:main')
    const target = join(root, 'target')
    git(root, 'clone', '-q', join(root, 'origin.git'), target)
    git(source, 'checkout', '-qb', 'feature')
    writeFileSync(join(source, 'b.txt'), 'committed\n')
    git(source, 'add', '.')
    git(source, 'commit', '-qm', 'feature work')
    writeFileSync(join(source, 'a.txt'), 'edited, not committed\n')
    writeFileSync(join(source, 'new.txt'), 'untracked\n')
    const head = git(source, 'rev-parse', 'HEAD')
    const statusBefore = git(source, 'status', '--porcelain')

    const held = await heldCommits(target, await shareBases(source, null))
    expect(held).toEqual([git(target, 'rev-parse', 'HEAD')])
    const userData = scratch()
    const dir = await openOutgoing(userData, 'packroundtrip1')
    const packed = await packCommits(source, dir, 'packroundtrip1', {
      basis: held,
      includeUncommitted: true,
      resend: false
    })
    const pack = await publishOutgoing('packroundtrip1', dir, packed.file, 50 * 1024 * 1024)
    const received = await relay(userData, 'packroundtrip1', 'packroundtrip1-in', pack)
    const ref = 'refs/orca/shared/ctx_a/1'
    await fetchBundle(target, received.file, 'packroundtrip1', ref, packed.tip)

    expect(packed.commitCount).toBe(2)
    expect(git(target, 'rev-parse', ref)).toBe(packed.tip)
    expect(git(target, 'show', `${ref}:a.txt`)).toBe('edited, not committed')
    expect(git(target, 'show', `${ref}:new.txt`)).toBe('untracked')
    expect(git(target, 'show', `${ref}~1:b.txt`)).toBe('committed')
    // The worker's branch, index and files are as they were; no transfer ref is left behind.
    expect(git(source, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(source, 'status', '--porcelain')).toBe(statusBefore)
    expect(git(source, 'for-each-ref', 'refs/orca')).toBe('')
    // Shared again with nothing new, it is refused rather than sent twice.
    await discardStaged('packroundtrip1')
    await discardStaged('packroundtrip1-in')
    const again = await openOutgoing(userData, 'packroundtrip2')
    await expect(
      packCommits(source, again, 'packroundtrip2', {
        basis: [head],
        includeUncommitted: false,
        resend: false
      })
    ).rejects.toThrow(/Nothing new to share/)
  })

  it('refuses a received pack that does not match its declared checksum', async () => {
    const userData = scratch()
    const content = Buffer.from('payload')
    await beginIncoming(userData, 'receivebad1', { bytes: content.length, sha256: '0'.repeat(64) })
    await writeIncomingChunk('receivebad1', 0, content.toString('base64'))
    await expect(verifiedIncoming('receivebad1')).rejects.toThrow(/checksum/)
    await expect(
      writeIncomingChunk('receivebad1', content.length, Buffer.from('more').toString('base64'))
    ).rejects.toThrow(/declared transfer size/)
  })

  it('refuses a pack over the size cap and leaves nothing staged', async () => {
    const userData = scratch()
    const dir = await openOutgoing(userData, 'packtoolarge1')
    const file = join(dir, 'big')
    writeFileSync(file, Buffer.alloc(4096))
    await expect(publishOutgoing('packtoolarge1', dir, file, 1024)).rejects.toBeInstanceOf(
      TransferTooLargeError
    )
    expect(existsSync(dir)).toBe(false)
    await expect(readStagedChunk('packtoolarge1', 0)).rejects.toThrow(/Unknown/)
  })

  it('refuses paths outside the worktree, skips symlinks inside it, and lands exactly the files sent', async () => {
    const root = scratch()
    const worktree = join(root, 'wt')
    mkdirSync(join(worktree, 'logs'), { recursive: true })
    writeFileSync(join(root, 'secret.txt'), 'outside\n')
    writeFileSync(join(worktree, 'logs', 'run.log'), 'log\n')
    writeFileSync(join(worktree, 'shot.png'), 'png\n')
    symlinkSync(join(root, 'secret.txt'), join(worktree, 'logs', 'escape'))
    symlinkSync(join(root, 'secret.txt'), join(worktree, 'link.txt'))

    await expect(collectSendFiles(worktree, ['../secret.txt'])).rejects.toBeInstanceOf(
      TransferPathError
    )
    await expect(collectSendFiles(worktree, [join(root, 'secret.txt')])).rejects.toBeInstanceOf(
      TransferPathError
    )
    await expect(collectSendFiles(worktree, ['link.txt'])).rejects.toBeInstanceOf(TransferPathError)
    const { files, skipped } = await collectSendFiles(worktree, ['logs', 'shot.png'])
    expect(files).toEqual(['logs/run.log', 'shot.png'])
    expect(skipped).toEqual(['logs/escape'])

    const dir = join(root, 'staging')
    mkdirSync(dir)
    const archive = await packFiles(worktree, files, dir)
    await expect(unpackFiles(archive, dir, join(root, 'bad'), ['../x'])).rejects.toBeInstanceOf(
      TransferPathError
    )
    await expect(unpackFiles(archive, dir, join(root, 'bad'), ['shot.png'])).rejects.toThrow(
      /exactly the declared files/
    )
    const dest = join(root, 'inbox')
    await unpackFiles(archive, dir, dest, files)
    expect(readFileSync(join(dest, 'logs', 'run.log'), 'utf8')).toBe('log\n')
    expect(readFileSync(join(dest, 'shot.png'), 'utf8')).toBe('png\n')
  })
})
