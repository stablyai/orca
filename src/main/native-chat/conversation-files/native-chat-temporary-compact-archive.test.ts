import { temporaryFlatObjectViews } from './native-chat-temporary-object-view'
import { temporaryGitDependents } from './native-chat-temporary-dependency-graph'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { prepareChatTemporaryFolder } from './native-chat-temporary-folder'
import { reclaimChatTemporaryBudget } from './native-chat-temporary-budget'
import { restoreTemporaryCheckoutArchive } from './native-chat-temporary-checkout-restore'
import { runTemporaryStorageGit } from './native-chat-temporary-git-output-proof'
import { maintainTemporaryRecoveryArchives } from './native-chat-temporary-archive-maintenance'

// Packing, independent recovery and expiration exercise real Git and persistent files.
it('keeps only unpublished work and private files, requires published prerequisites, and expires recovery without touching a restored copy', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-compact-recovery-'))
  try {
    const supplier = join(directory, 'view-only-supplier')
    await mkdir(join(supplier, 'pack'), { recursive: true })
    const views = join(directory, 'flat-view-proof')
    await temporaryFlatObjectViews(views, [supplier])
    expect((await temporaryGitDependents([directory], [supplier])).has(supplier)).toBe(true)
    await rm(views, { recursive: true })
    const key = 'f'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    const provider = join(directory, 'published')
    const working = join(folder, 'working')
    const restored = join(folder, 'restored')
    const git = async (path: string, args: string[]) =>
      (await gitExecFileAsync(args, { cwd: path })).stdout
    await mkdir(provider)
    await git(provider, ['init'])
    await writeFile(join(provider, '.gitignore'), '.env\nnode_modules/\nbuild/\n*.tsbuildinfo\n')
    await writeFile(join(provider, 'public.bin'), randomBytes(2 * 1024 ** 2))
    await writeFile(join(provider, 'source.txt'), 'published')
    await git(provider, ['add', '.'])
    await git(provider, [
      '-c',
      'user.name=Recovery',
      '-c',
      'user.email=recovery@example.invalid',
      'commit',
      '-m',
      'published'
    ])
    await git(provider, [
      '-c',
      'user.name=Recovery',
      '-c',
      'user.email=recovery@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'published tip'
    ])
    const published = (await git(provider, ['rev-parse', 'HEAD'])).trim()
    await git(provider, ['remote', 'add', 'upstream', 'https://example.invalid/fixture/repo.git'])
    await git(provider, ['update-ref', 'refs/remotes/upstream/main', published])
    await git(folder, [
      '-c',
      'protocol.file.allow=always',
      'clone',
      '--depth',
      '1',
      '--no-local',
      provider,
      working
    ])
    await writeFile(join(working, 'source.txt'), 'local commit')
    await git(working, ['add', '.'])
    await git(working, [
      '-c',
      'user.name=Recovery',
      '-c',
      'user.email=recovery@example.invalid',
      'commit',
      '-m',
      'private'
    ])
    await writeFile(join(working, 'source.txt'), 'staged private')
    await git(working, ['add', '.'])
    await writeFile(join(working, 'source.txt'), 'unstaged private')
    await writeFile(join(working, '.env'), 'private configuration')
    await writeFile(join(working, 'build.tsbuildinfo'), randomBytes(9 * 1024 ** 2))
    await mkdir(join(working, 'node_modules'))
    await writeFile(join(working, 'node_modules', 'regenerable.bin'), randomBytes(2 * 1024 ** 2))
    const options = {
      apply: true,
      maxChatBytes: 1,
      minimumFreeBytes: 0,
      generatedIdleMs: 0,
      reclaimCheckouts: true,
      skipGeneratedReclaim: true,
      sessionKeys: new Set([key]),
      dependencyRoots: [directory],
      publishedRepositories: [provider],
      canRemoveCheckout: async () => true,
      runGit: runTemporaryStorageGit
    }
    const result = await reclaimChatTemporaryBudget(directory, options)
    expect(result.chats[0].heldCheckouts).toEqual([])
    expect(result.checkoutsRemoved).toBe(1)
    const recordPath = result.chats[0].archiveRecords[0]
    const record = JSON.parse(await readFile(recordPath, 'utf8'))
    expect(record.version).toBe(2)
    expect(
      record.files.some(
        (file: { path: string }) =>
          file.path === 'public.bin' ||
          file.path.startsWith('node_modules') ||
          file.path.endsWith('.tsbuildinfo')
      )
    ).toBe(false)
    expect((await stat(join(recordPath, '..', 'work.bundle'))).size).toBeLessThan(128 * 1024)
    let previousObjects = join(provider, '.git', 'objects')
    for (let depth = 0; depth < 10; depth++) {
      const objects = join(directory, `old-alternate-${depth}`)
      await mkdir(join(objects, 'info'), { recursive: true })
      await writeFile(
        join(previousObjects, 'info', 'alternates'),
        `${objects.replaceAll('\\', '/')}\n`
      )
      previousObjects = objects
    }
    await restoreTemporaryCheckoutArchive(recordPath, restored, runTemporaryStorageGit, false, 0)
    expect((await git(restored, ['show', 'HEAD:source.txt'])).trim()).toBe('local commit')
    expect((await git(restored, ['show', 'HEAD~2:source.txt'])).trim()).toBe('published')
    await expect(stat(join(restored, '.git', 'shallow'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await git(restored, ['show', ':source.txt'])).trim()).toBe('staged private')
    expect(await readFile(join(restored, 'source.txt'), 'utf8')).toBe('unstaged private')
    expect(await readFile(join(restored, '.env'), 'utf8')).toBe('private configuration')
    await expect(stat(join(restored, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' })
    const repeated = await reclaimChatTemporaryBudget(directory, options)
    expect(repeated.checkoutsRemoved).toBe(1)
    const newerRecord = repeated.chats[0].archiveRecords[0]
    const newer = JSON.parse(await readFile(newerRecord, 'utf8'))
    expect(newer.files.some((file: { path: string }) => file.path === 'public.bin')).toBe(false)
    await restoreTemporaryCheckoutArchive(newerRecord, restored, runTemporaryStorageGit, false, 0)
    const measured = await reclaimChatTemporaryBudget(directory, { ...options, archivesOnly: true })
    const bounded = await reclaimChatTemporaryBudget(directory, {
      ...options,
      archivesOnly: true,
      archiveBudgetBytes: measured.archiveMaintenance.bytes - 1
    })
    expect(bounded.archiveMaintenance.expired).toBe(1)
    await expect(readFile(recordPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await stat(newerRecord)).isFile()).toBe(true)
    await rm(provider, { recursive: true })
    await expect(
      restoreTemporaryCheckoutArchive(
        newerRecord,
        join(folder, 'missing-base'),
        runTemporaryStorageGit,
        false,
        0
      )
    ).rejects.toThrow('--fetch-published')
    await expect(stat(join(folder, 'missing-base'))).rejects.toMatchObject({ code: 'ENOENT' })
    const expired = await reclaimChatTemporaryBudget(directory, {
      ...options,
      archivesOnly: true,
      archiveNow: Date.now() + 31 * 24 * 60 * 60_000
    })
    expect(expired.archiveMaintenance.expired).toBe(1)
    await expect(readFile(newerRecord)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(restored, 'source.txt'), 'utf8')).toBe('unstaged private')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)

it('finishes a verified archive migration after its selection budget ends', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-migration-yield-'))
  try {
    const key = '1'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    const working = join(folder, 'working')
    await mkdir(working)
    const git = async (args: string[]) => (await gitExecFileAsync(args, { cwd: working })).stdout
    await git(['init'])
    await writeFile(join(working, 'source.txt'), 'preserved work')
    await git(['add', '.'])
    const initial = await reclaimChatTemporaryBudget(directory, {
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
    const record = initial.chats[0].archiveRecords[0]
    await rm(join(record, '..', 'selection-revision'))
    let selectionEnded = false
    let replacement = ''
    const result = await maintainTemporaryRecoveryArchives(
      directory,
      {
        minimumFreeBytes: 0,
        dependencyRoots: [directory],
        runGit: async (...args: Parameters<typeof runTemporaryStorageGit>) => {
          const value = await runTemporaryStorageGit(...args)
          if (args[1].includes('bundle') && args[1].includes('verify')) {
            selectionEnded = true
          }
          return value
        },
        onArchiveCompacted: (_source, saved) => {
          replacement = saved
        }
      },
      () => selectionEnded
    )
    expect(selectionEnded).toBe(true)
    expect(result.migrated).toBe(1)
    const archiveRoot = resolve(replacement, '..', '..', '..')
    const index = (await readFile(join(archiveRoot, 'INDEX.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(index.find((row) => resolve(archiveRoot, row.record) === replacement)).toMatchObject({
      originalPath: working
    })
    await expect(stat(record)).rejects.toMatchObject({ code: 'ENOENT' })
    const restored = join(folder, 'restored')
    await restoreTemporaryCheckoutArchive(replacement, restored, runTemporaryStorageGit, false, 0)
    expect(await readFile(join(restored, 'source.txt'), 'utf8')).toBe('preserved work')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)
