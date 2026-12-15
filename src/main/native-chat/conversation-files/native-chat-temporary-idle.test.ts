import { stat, mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { prepareChatTemporaryFolder } from './native-chat-temporary-folder'
import { reclaimChatTemporaryBudget } from './native-chat-temporary-budget'
import { runTemporaryStorageGit } from './native-chat-temporary-git-output-proof'
import { restoreTemporaryCheckoutArchive } from './native-chat-temporary-checkout-restore'

// Real Git archive creation, rollback and restoration can exceed the default timeout.
it('rechecks idle chat ownership before reclaiming below budget and preserves unpublished work', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-idle-archive-'))
  try {
    const key = 'a'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    const repo = join(folder, 'copy')
    await mkdir(repo)
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: repo })
    await git(['init'])
    await writeFile(join(repo, 'file'), 'original')
    await git(['add', 'file'])
    await git([
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-m',
      'private'
    ])
    await writeFile(join(repo, 'file'), 'local edit')
    const options = {
      apply: true,
      reclaimCheckouts: true,
      minimumFreeBytes: 0,
      dependencyRoots: [directory],
      runGit: runTemporaryStorageGit,
      canRemoveCheckout: async () => true,
      canRemoveSession: () => true,
      listHeld: () => new Set([key]),
      now: (await stat(join(repo, 'file'))).ctimeMs + 2 * 60 * 60_000
    }
    expect((await reclaimChatTemporaryBudget(directory, options)).checkoutsRemoved).toBe(0)
    const aged = { ...options, now: Date.UTC(2100, 0, 1) }
    for (const active of [false, null]) {
      expect(
        (await reclaimChatTemporaryBudget(directory, { ...aged, canRemoveSession: () => active }))
          .checkoutsRemoved
      ).toBe(0)
    }
    expect(
      (await reclaimChatTemporaryBudget(directory, { ...aged, listHeld: () => null }))
        .checkoutsRemoved
    ).toBe(0)
    const reopened = await reclaimChatTemporaryBudget(directory, {
      ...options,
      listHeld: () => new Set<string>(),
      canRemoveSession: (_key: string, path?: string) => !path?.includes('.orca-removing-')
    })
    expect(reopened.checkoutsRemoved).toBe(0)
    expect(await readFile(join(repo, 'file'), 'utf8')).toBe('local edit')
    const result = await reclaimChatTemporaryBudget(directory, aged)
    expect(result.chats[0].pressure).toBe(false)
    expect(result.checkoutsRemoved).toBe(1)
    await expect(readFile(join(repo, 'file'))).rejects.toMatchObject({ code: 'ENOENT' })
    const restored = join(directory, 'restored')
    await restoreTemporaryCheckoutArchive(
      result.chats[0].archiveRecords[0],
      restored,
      runTemporaryStorageGit,
      false,
      0
    )
    expect(await readFile(join(restored, 'file'), 'utf8')).toBe('local edit')
    expect((await gitExecFileAsync(['show', 'HEAD:file'], { cwd: restored })).stdout).toBe(
      'original'
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 60_000)
