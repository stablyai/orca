import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { prepareChatTemporaryFolder } from './native-chat-temporary-folder'
import { reclaimChatTemporaryBudget } from './native-chat-temporary-budget'
import { restoreTemporaryCheckoutArchive } from './native-chat-temporary-checkout-restore'
import { runTemporaryStorageGit } from './native-chat-temporary-git-output-proof'

// Real Git packing and verified filesystem recovery can exceed the default test timeout.
it('archives a whole dirty shared clone with unpublished refs, staged data, ignored bytes without dangling Git objects before removing it, and restores it without its supplier', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-checkout-archive-'))
  try {
    const key = 'b'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    const fixture = join(directory, 'not-a-live-repository')
    await mkdir(fixture)
    await writeFile(join(fixture, '.git'), 'gitdir: /missing-test-fixture/.git/worktrees/example\n')
    const provider = join(folder, 'provider')
    const originalConsumer = join(folder, 'consumer')
    let consumer = originalConsumer
    await mkdir(provider)
    const git = async (path: string, args: string[], stdin?: string) =>
      (await gitExecFileAsync(args, { cwd: path, stdin })).stdout
    await git(provider, ['init'])
    await writeFile(join(provider, '.gitignore'), '.env\n')
    await writeFile(join(provider, 'source.txt'), 'committed')
    await writeFile(join(provider, 'asset.bin'), randomBytes(10 * 1024 ** 2))
    await git(provider, ['add', '.'])
    await git(provider, [
      '-c',
      'user.name=Archive',
      '-c',
      'user.email=archive@example.invalid',
      'commit',
      '-m',
      'unpublished'
    ])
    await git(folder, ['clone', '--shared', provider, consumer])
    await git(consumer, ['config', 'core.worktree', consumer])
    const head = (await git(consumer, ['rev-parse', 'HEAD'])).trim()
    const side = (
      await git(consumer, [
        '-c',
        'user.name=Archive',
        '-c',
        'user.email=archive@example.invalid',
        'commit-tree',
        'HEAD^{tree}',
        '-p',
        head,
        '-m',
        'side'
      ])
    ).trim()
    await git(consumer, ['update-ref', 'refs/heads/unpublished-side', side])
    await writeFile(join(consumer, 'source.txt'), 'staged content')
    await git(consumer, ['add', 'source.txt'])
    await writeFile(join(consumer, 'source.txt'), 'unstaged content')
    const asset = randomBytes(10 * 1024 ** 2)
    await writeFile(join(consumer, 'asset.bin'), asset)
    await git(consumer, ['update-index', '--assume-unchanged', 'asset.bin'])
    const binary = Buffer.from([0, 255, 128, 13, 10, 0])
    await writeFile(join(consumer, '.env'), binary)
    if (process.platform !== 'win32') {
      await symlink('source.txt', join(consumer, 'source-link'))
    }
    const dangling = (
      await git(consumer, ['hash-object', '-w', '--stdin'], 'unreferenced original bytes')
    ).trim()
    for (const path of [provider, consumer]) {
      await git(path, ['repack', '-a', '-d'])
      await git(path, ['multi-pack-index', 'write'])
    }
    const index = await readFile(join(consumer, '.git', 'index'))
    const refs = await git(consumer, ['for-each-ref', '--format=%(refname) %(objectname)'])
    const failures: string[] = []
    const options = {
      maxChatBytes: 1,
      minimumFreeBytes: 0,
      generatedIdleMs: 0,
      now: Date.UTC(2100, 0, 1),
      reclaimCheckouts: true,
      dependencyRoots: [directory],
      sessionKeys: new Set([key]),
      canRemoveCheckout: async () => true,
      runGit: runTemporaryStorageGit,
      onCheckoutHeld: (_path: string, error: unknown) => {
        failures.push(String(error))
      }
    }
    const preview = await reclaimChatTemporaryBudget(directory, options)
    expect(preview.chats[0].checkoutPaths).toEqual([consumer])
    expect(await readFile(join(consumer, 'source.txt'), 'utf8')).toBe('unstaged content')
    const result = await reclaimChatTemporaryBudget(directory, { ...options, apply: true })
    expect(failures.filter((reason) => !reason.includes('depends on these Git objects'))).toEqual(
      []
    )
    expect(result).toMatchObject({ checkoutsRemoved: 1, failed: 0 })
    await expect(readFile(join(consumer, 'source.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(provider, 'source.txt'), 'utf8')).toBe('committed')
    await rm(provider, { recursive: true })
    const record = result.chats[0].archiveRecords[0]
    consumer = join(folder, 'recovered-at-a-different-path')
    await restoreTemporaryCheckoutArchive(record, consumer, runTemporaryStorageGit, false, 0)
    expect((await git(consumer, ['rev-parse', '--show-toplevel'])).trim()).toBe(consumer)
    expect(await readFile(join(consumer, 'source.txt'), 'utf8')).toBe('unstaged content')
    expect((await readFile(join(consumer, '.env'))).equals(binary)).toBe(true)
    expect((await readFile(join(consumer, 'asset.bin'))).equals(asset)).toBe(true)
    expect((await readFile(join(consumer, '.git', 'index'))).equals(index)).toBe(true)
    expect(await git(consumer, ['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(refs)
    expect((await git(consumer, ['show', ':source.txt'])).trim()).toBe('staged content')
    expect((await git(consumer, ['show', 'HEAD:source.txt'])).trim()).toBe('committed')
    await expect(git(consumer, ['cat-file', 'blob', dangling])).rejects.toThrow()
    await expect(
      restoreTemporaryCheckoutArchive(record, consumer, runTemporaryStorageGit, false, 0)
    ).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(join(consumer, 'source.txt'), 'utf8')).toBe('unstaged content')
    await rm(join(consumer, '.git', 'index'))
    const second = await reclaimChatTemporaryBudget(directory, { ...options, apply: true })
    expect(second.chats[0].heldCheckouts).toEqual([])
    expect(second.checkoutsRemoved).toBe(1)
    await restoreTemporaryCheckoutArchive(
      second.chats[0].archiveRecords[0],
      consumer,
      runTemporaryStorageGit,
      false,
      0
    )
    expect((await readFile(join(consumer, '.env'))).equals(binary)).toBe(true)
    await expect(readFile(join(consumer, '.git', 'index'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    const payload = JSON.parse(await readFile(record, 'utf8'))
    payload.files[1].path = '../escape'
    await writeFile(record, JSON.stringify(payload))
    await expect(
      restoreTemporaryCheckoutArchive(
        record,
        join(folder, 'escaped'),
        runTemporaryStorageGit,
        false,
        0
      )
    ).rejects.toThrow('differs from verified Git checkpoint')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)

// Real Git packing and verified filesystem recovery can exceed the default test timeout.
it('restores a parked checkout when a new Git dependent or a late edit appears, retaining the latest bytes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-checkout-race-'))
  try {
    const key = 'c'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    const checkout = join(folder, 'source')
    const dependent = join(folder, 'late-dependent')
    await mkdir(checkout)
    const git = async (path: string, args: string[]) =>
      (await gitExecFileAsync(args, { cwd: path })).stdout
    await git(checkout, ['init'])
    await writeFile(join(checkout, 'source.txt'), 'original')
    await git(checkout, ['add', '.'])
    await git(checkout, [
      '-c',
      'user.name=Archive',
      '-c',
      'user.email=archive@example.invalid',
      'commit',
      '-m',
      'source'
    ])
    const options = {
      apply: true,
      maxChatBytes: 1,
      minimumFreeBytes: 0,
      generatedIdleMs: 0,
      now: Date.UTC(2100, 0, 1),
      reclaimCheckouts: true,
      dependencyRoots: [directory],
      sessionKeys: new Set([key]),
      runGit: runTemporaryStorageGit
    }
    let injected = false
    const result = await reclaimChatTemporaryBudget(directory, {
      ...options,
      canRemoveCheckout: async (_key, _original, current) => {
        if (current !== checkout && !injected) {
          injected = true
          await mkdir(dependent)
          await git(dependent, ['init'])
          await mkdir(join(dependent, '.git', 'objects', 'info'), { recursive: true })
          await writeFile(
            join(dependent, '.git', 'objects', 'info', 'alternates'),
            `${join(checkout, '.git', 'objects')}\n`
          )
        }
        return true
      }
    })
    expect(injected).toBe(true)
    expect(result.checkoutsRemoved).toBe(0)
    expect(await readFile(join(checkout, 'source.txt'), 'utf8')).toBe('original')
    await rm(dependent, { recursive: true })
    injected = false
    const edited = await reclaimChatTemporaryBudget(directory, {
      ...options,
      canRemoveCheckout: async (_key, _original, current) => {
        if (current !== checkout && !injected) {
          injected = true
          await writeFile(join(current, 'source.txt'), 'late unsaved work')
        }
        return true
      }
    })
    expect(edited.checkoutsRemoved).toBe(0)
    expect(await readFile(join(checkout, 'source.txt'), 'utf8')).toBe('late unsaved work')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)

// Real Git packing and verified filesystem recovery can exceed the default test timeout.
it('archives a dirty linked worktree, removes only its private registration and restores independently at a new path', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-linked-archive-'))
  try {
    const key = 'd'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    const provider = join(directory, 'provider')
    const working = join(folder, 'linked')
    const locked = join(folder, 'locked')
    const recovered = join(folder, 'recovered')
    const git = async (path: string, args: string[]) =>
      (await gitExecFileAsync(args, { cwd: path })).stdout
    await mkdir(provider)
    await git(provider, ['init'])
    await writeFile(join(provider, '.gitignore'), '.env\n')
    await writeFile(join(provider, 'source.txt'), 'committed')
    await git(provider, ['add', '.'])
    await git(provider, [
      '-c',
      'user.name=Archive',
      '-c',
      'user.email=archive@example.invalid',
      'commit',
      '-m',
      'source'
    ])
    await git(provider, ['worktree', 'add', '-b', 'private-branch', working])
    await git(provider, ['worktree', 'add', '-b', 'locked-branch', locked])
    await git(provider, ['worktree', 'lock', locked])
    const head = (await git(working, ['rev-parse', 'HEAD'])).trim()
    const admin = (await git(working, ['rev-parse', '--git-dir'])).trim()
    await writeFile(join(working, 'source.txt'), 'staged')
    await git(working, ['add', '.'])
    await writeFile(join(working, 'source.txt'), 'unstaged')
    const secret = Buffer.from([0, 255, 10, 31])
    await writeFile(join(working, '.env'), secret)
    const index = await readFile(join(admin, 'index'))
    const result = await reclaimChatTemporaryBudget(directory, {
      apply: true,
      maxChatBytes: 1,
      minimumFreeBytes: 0,
      generatedIdleMs: 0,
      now: Date.UTC(2100, 0, 1),
      reclaimCheckouts: true,
      dependencyRoots: [directory],
      sessionKeys: new Set([key]),
      canRemoveCheckout: async () => true,
      runGit: runTemporaryStorageGit
    })
    expect(result.chats[0].heldCheckouts.map((row) => row.reason)).toEqual([
      'Linked worktree is locked'
    ])
    expect(result.checkoutsRemoved).toBe(1)
    await expect(readFile(join(working, 'source.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(admin, 'HEAD'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(locked, 'source.txt'), 'utf8')).toBe('committed')
    expect(await readFile(join(provider, 'source.txt'), 'utf8')).toBe('committed')
    expect((await git(provider, ['worktree', 'list', '--porcelain'])).includes(working)).toBe(false)
    await rm(provider, { recursive: true })
    await restoreTemporaryCheckoutArchive(
      result.chats[0].archiveRecords[0],
      recovered,
      runTemporaryStorageGit,
      false,
      0
    )
    expect((await git(recovered, ['rev-parse', 'HEAD'])).trim()).toBe(head)
    expect((await git(recovered, ['symbolic-ref', 'HEAD'])).trim()).toBe(
      'refs/heads/private-branch'
    )
    expect((await readFile(join(recovered, '.git', 'index'))).equals(index)).toBe(true)
    expect((await git(recovered, ['show', ':source.txt'])).trim()).toBe('staged')
    expect(await readFile(join(recovered, 'source.txt'), 'utf8')).toBe('unstaged')
    expect((await readFile(join(recovered, '.env'))).equals(secret)).toBe(true)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)

// Real Git packing and verified filesystem recovery can exceed the default test timeout.
it('preserves staged and unstaged files in a temporary repository before its first commit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-unborn-archive-'))
  try {
    const key = 'e'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    const working = join(folder, 'unborn')
    const restored = join(folder, 'restored')
    const git = async (path: string, args: string[]) =>
      (await gitExecFileAsync(args, { cwd: path })).stdout
    await mkdir(working)
    await git(working, ['init'])
    await writeFile(join(working, 'source.txt'), 'staged without commit')
    await git(working, ['add', '.'])
    await writeFile(join(working, 'source.txt'), 'unstaged without commit')
    const index = await readFile(join(working, '.git', 'index'))
    const result = await reclaimChatTemporaryBudget(directory, {
      apply: true,
      maxChatBytes: 1,
      minimumFreeBytes: 0,
      generatedIdleMs: 0,
      now: Date.UTC(2100, 0, 1),
      reclaimCheckouts: true,
      dependencyRoots: [directory],
      sessionKeys: new Set([key]),
      canRemoveCheckout: async () => true,
      runGit: runTemporaryStorageGit
    })
    expect(result.chats[0].heldCheckouts).toEqual([])
    expect(result.checkoutsRemoved).toBe(1)
    await restoreTemporaryCheckoutArchive(
      result.chats[0].archiveRecords[0],
      restored,
      runTemporaryStorageGit,
      false,
      0
    )
    expect((await readFile(join(restored, '.git', 'index'))).equals(index)).toBe(true)
    expect((await git(restored, ['show', ':source.txt'])).trim()).toBe('staged without commit')
    expect(await readFile(join(restored, 'source.txt'), 'utf8')).toBe('unstaged without commit')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)
