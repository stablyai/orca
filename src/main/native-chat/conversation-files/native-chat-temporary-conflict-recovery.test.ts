import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { reclaimChatTemporaryBudget } from './native-chat-temporary-budget'
import { restoreTemporaryCheckoutArchive } from './native-chat-temporary-checkout-restore'
import { prepareChatTemporaryFolder } from './native-chat-temporary-folder'
import { runTemporaryStorageGit } from './native-chat-temporary-git-output-proof'

// ast-grep-ignore: test-timeout-needs-reason -- Real Git packing and independent restores run on slow CI filesystems.
it('restores every unmerged index stage and working bytes independently, including file/directory conflicts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-conflict-recovery-'))
  try {
    const key = '2'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    const working = join(folder, 'working')
    const restored = join(folder, 'restored')
    await mkdir(working)
    const git = async (path: string, args: string[], stdin?: string) =>
      (await gitExecFileAsync(args, { cwd: path, stdin })).stdout
    await git(working, ['init'])
    await writeFile(join(working, 'normal.txt'), 'committed normal')
    await git(working, ['add', '.'])
    await git(working, [
      '-c',
      'user.name=Recovery',
      '-c',
      'user.email=recovery@example.invalid',
      'commit',
      '-m',
      'base'
    ])
    await writeFile(join(working, 'normal.txt'), 'staged normal')
    await git(working, ['add', 'normal.txt'])
    await writeFile(join(working, 'normal.txt'), 'unstaged normal')
    const base = (await git(working, ['hash-object', '-w', '--stdin'], 'conflict base')).trim()
    const ours = (await git(working, ['hash-object', '-w', '--stdin'], 'conflict ours')).trim()
    const theirs = (await git(working, ['hash-object', '-w', '--stdin'], 'conflict theirs')).trim()
    const automatic = (
      await git(working, ['hash-object', '-w', '--stdin'], 'automatic merge work')
    ).trim()
    const automaticTree = (
      await git(working, ['mktree'], `100644 blob ${automatic}\tauto.txt\n`)
    ).trim()
    const mergeHead = (
      await git(working, [
        '-c',
        'user.name=Recovery',
        '-c',
        'user.email=recovery@example.invalid',
        'commit-tree',
        automaticTree,
        '-p',
        'HEAD',
        '-m',
        'unreferenced merge side'
      ])
    ).trim()
    await writeFile(join(working, '.git', 'MERGE_HEAD'), `${mergeHead}\n`)
    await writeFile(join(working, '.git', 'AUTO_MERGE'), `${automaticTree}\n`)
    await writeFile(join(working, '.git', 'MERGE_MSG'), 'pending merge message')
    await writeFile(join(working, '.git', 'MERGE_MODE'), '')
    await git(
      working,
      ['update-index', '--index-info'],
      `100644 ${base} 1\tconflict.txt\n100644 ${ours} 2\tconflict.txt\n100644 ${theirs} 3\tconflict.txt\n100644 ${ours} 2\tpivot\n100644 ${theirs} 3\tpivot/child.txt\n`
    )
    await writeFile(join(working, 'conflict.txt'), 'manual conflict resolution')
    await mkdir(join(working, 'pivot'))
    await writeFile(join(working, 'pivot', 'child.txt'), 'directory working bytes')
    const entries = await git(working, ['ls-files', '--stage', '-z'])
    const index = await readFile(join(working, '.git', 'index'))
    const result = await reclaimChatTemporaryBudget(directory, {
      apply: true,
      reclaimCheckouts: true,
      skipGeneratedReclaim: true,
      maxChatBytes: 1,
      minimumFreeBytes: 0,
      generatedIdleMs: 0,
      sessionKeys: new Set([key]),
      dependencyRoots: [directory],
      canRemoveCheckout: async () => true,
      runGit: runTemporaryStorageGit
    })
    expect(result.chats[0].heldCheckouts).toEqual([])
    expect(result.checkoutsRemoved).toBe(1)
    await expect(readFile(join(working, 'conflict.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    await restoreTemporaryCheckoutArchive(
      result.chats[0].archiveRecords[0],
      restored,
      runTemporaryStorageGit,
      false,
      0
    )
    expect((await readFile(join(restored, '.git', 'index'))).equals(index)).toBe(true)
    expect(await git(restored, ['ls-files', '--stage', '-z'])).toBe(entries)
    expect((await git(restored, ['show', ':1:conflict.txt'])).trim()).toBe('conflict base')
    expect((await git(restored, ['show', ':2:conflict.txt'])).trim()).toBe('conflict ours')
    expect((await git(restored, ['show', ':3:conflict.txt'])).trim()).toBe('conflict theirs')
    expect((await git(restored, ['show', ':2:pivot'])).trim()).toBe('conflict ours')
    expect((await git(restored, ['show', ':3:pivot/child.txt'])).trim()).toBe('conflict theirs')
    expect((await git(restored, ['show', ':normal.txt'])).trim()).toBe('staged normal')
    expect((await git(restored, ['rev-parse', '--verify', 'MERGE_HEAD'])).trim()).toBe(mergeHead)
    expect((await git(restored, ['show', `${automaticTree}:auto.txt`])).trim()).toBe(
      'automatic merge work'
    )
    expect(await readFile(join(restored, '.git', 'MERGE_MSG'), 'utf8')).toBe(
      'pending merge message'
    )
    expect(await readFile(join(restored, '.git', 'MERGE_MODE'), 'utf8')).toBe('')
    expect(await readFile(join(restored, 'normal.txt'), 'utf8')).toBe('unstaged normal')
    expect(await readFile(join(restored, 'conflict.txt'), 'utf8')).toBe(
      'manual conflict resolution'
    )
    expect(await readFile(join(restored, 'pivot', 'child.txt'), 'utf8')).toBe(
      'directory working bytes'
    )
    await expect(
      readFile(join(restored, '.git', 'objects', 'info', 'alternates'))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)
