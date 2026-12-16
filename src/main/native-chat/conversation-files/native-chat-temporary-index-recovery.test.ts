import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { reclaimChatTemporaryBudget } from './native-chat-temporary-budget'
import { restoreTemporaryCheckoutArchive } from './native-chat-temporary-checkout-restore'
import { prepareChatTemporaryFolder } from './native-chat-temporary-folder'
import { runTemporaryStorageGit } from './native-chat-temporary-git-output-proof'

// ast-grep-ignore: test-timeout-needs-reason -- Real Git packing and independent restores run on slow CI filesystems.
it('reconstructs exact index trees and matching blobs privately, retaining mismatched bytes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-index-tree-recovery-'))
  try {
    const key = '8'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    const working = join(folder, 'working')
    await mkdir(join(working, 'nested'), { recursive: true })
    const git = async (path: string, args: string[]) =>
      (await gitExecFileAsync(args, { cwd: path })).stdout.trim()
    await git(working, ['init'])
    await writeFile(join(working, 'nested', 'source.txt'), 'published')
    await writeFile(join(working, 'local.txt'), 'local base')
    await git(working, ['add', '.'])
    await git(working, [
      '-c',
      'user.name=Recovery',
      '-c',
      'user.email=recovery@example.invalid',
      'commit',
      '-m',
      'initial'
    ])
    const tree = await git(working, ['rev-parse', 'HEAD:nested'])
    const blob = await git(working, ['rev-parse', 'HEAD:nested/source.txt'])
    await writeFile(join(working, 'local.txt'), 'staged private')
    await git(working, ['add', 'local.txt'])
    await git(working, ['write-tree'])
    const originalIndex = await readFile(join(working, '.git', 'index'))
    await writeFile(join(working, 'local.txt'), 'unstaged private')
    const objectPath = (oid: string) =>
      join(working, '.git', 'objects', oid.slice(0, 2), oid.slice(2))
    await rm(objectPath(tree))
    await rm(objectPath(blob))
    await writeFile(join(working, 'nested', 'source.txt'), 'different uncommitted bytes')
    const options = {
      apply: true,
      reclaimCheckouts: true,
      skipGeneratedReclaim: true,
      maxChatBytes: 1,
      minimumFreeBytes: 0,
      generatedIdleMs: 0,
      sessionKeys: new Set([key]),
      dependencyRoots: [directory],
      canRemoveCheckout: async () => true
    }
    const retained = await reclaimChatTemporaryBudget(directory, {
      ...options,
      runGit: runTemporaryStorageGit
    })
    expect(retained.checkoutsRemoved).toBe(0)
    expect(retained.chats[0].heldCheckouts).toHaveLength(1)
    expect(retained.chats[0].heldCheckouts[0].reason).toContain(blob)
    const retainedIndex = await readFile(join(working, '.git', 'index'))
    expect(retainedIndex.length).toBe(originalIndex.length)
    expect(retainedIndex.equals(originalIndex)).toBe(true)
    expect(await readFile(join(working, 'local.txt'), 'utf8')).toBe('unstaged private')
    expect(await readFile(join(working, 'nested', 'source.txt'), 'utf8')).toBe(
      'different uncommitted bytes'
    )
    await expect(stat(objectPath(tree))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(objectPath(blob))).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(join(working, 'nested', 'source.txt'), 'published')
    const reclaimed = await reclaimChatTemporaryBudget(directory, options)
    expect(reclaimed.chats[0].heldCheckouts).toEqual([])
    expect(reclaimed.checkoutsRemoved).toBe(1)
    const restored = join(directory, 'restored')
    await restoreTemporaryCheckoutArchive(
      reclaimed.chats[0].archiveRecords[0],
      restored,
      runTemporaryStorageGit,
      false,
      0
    )
    const restoredIndex = await readFile(join(restored, '.git', 'index'))
    expect(restoredIndex.length).toBe(originalIndex.length)
    expect(restoredIndex.equals(originalIndex)).toBe(true)
    expect(await git(restored, ['show', 'HEAD:nested/source.txt'])).toBe('published')
    expect(await git(restored, ['show', ':local.txt'])).toBe('staged private')
    expect(await readFile(join(restored, 'local.txt'), 'utf8')).toBe('unstaged private')
    await git(restored, ['fsck', '--connectivity-only', '--no-dangling', '--no-reflogs', 'HEAD'])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)
