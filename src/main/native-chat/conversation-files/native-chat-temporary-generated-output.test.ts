import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  prepareChatTemporaryFolder,
  chatTemporaryRoot,
  inspectChatTemporaryParks,
  inspectChatTemporaryStorage,
  sweepChatTemporaryStorage
} from './native-chat-temporary-storage'
import { parkTemporaryEntry, temporaryScanBudget } from './native-chat-temporary-entry-state'
import { proveTemporaryGeneratedOutput } from './native-chat-temporary-git-output-proof'
import { nativeChatScratchRootFor } from './native-chat-scratch-folder'

it('reclaims legacy scratch only with explicit generated-output consent and preserves source, Git, nested repos and active sessions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-temporary-output-'))
  try {
    const key = 'e'.repeat(32)
    const folder = join(nativeChatScratchRootFor(directory), key)
    await mkdir(folder, { recursive: true })
    const clone = join(folder, 'clone')
    await mkdir(clone)
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: clone })
    await git(['init'])
    await writeFile(join(clone, 'package.json'), '{}')
    await writeFile(join(clone, '.gitignore'), 'node_modules/\ndist/\nbuild/\nout/\ntarget/\n')
    await writeFile(join(clone, 'source.txt'), 'committed source')
    await mkdir(join(clone, 'dist'))
    await writeFile(join(clone, 'dist', 'source.txt'), 'tracked output is source')
    await git(['add', 'package.json', '.gitignore', 'source.txt'])
    await git(['add', '-f', 'dist/source.txt'])
    await git([
      '-c',
      'user.name=Cleanup',
      '-c',
      'user.email=cleanup@example.invalid',
      'commit',
      '-m',
      'local-only source'
    ])
    const head = (await git(['rev-parse', 'HEAD'])).stdout.trim()
    await mkdir(join(clone, 'crates', 'core', 'target'), { recursive: true })
    await writeFile(join(clone, 'crates', 'core', 'Cargo.toml'), '[package]')
    await writeFile(join(clone, 'crates', 'core', 'target', 'cache.bin'), 'generated Rust')
    await writeFile(join(clone, 'source.txt'), 'local uncommitted source')
    await mkdir(join(clone, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(clone, 'node_modules', 'pkg', 'index.js'), 'generated')
    await mkdir(join(clone, 'build', '.git'), { recursive: true })
    await writeFile(join(clone, 'build', 'only-copy.txt'), 'nested local repository')
    const outside = join(directory, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'keep.txt'), 'outside')
    await symlink(outside, join(clone, 'out'), process.platform === 'win32' ? 'junction' : 'dir')
    const options = {
      now: Date.UTC(2100, 0, 1),
      listHeld: () => new Set<string>(),
      canRemoveSession: () => true,
      isGeneratedOutput: proveTemporaryGeneratedOutput,
      scope: 'scratch-generated' as const
    }
    expect(await sweepChatTemporaryStorage(directory, options)).toEqual({ removed: 0, failed: 0 })
    expect(
      await sweepChatTemporaryStorage(directory, {
        ...options,
        discardGeneratedOutputs: true,
        canRemoveSession: () => false
      })
    ).toEqual({ removed: 0, failed: 0 })
    expect(
      await sweepChatTemporaryStorage(directory, { ...options, discardGeneratedOutputs: true })
    ).toEqual({ removed: 2, failed: 0 })
    await expect(readFile(join(clone, 'node_modules', 'pkg', 'index.js'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    await expect(
      readFile(join(clone, 'crates', 'core', 'target', 'cache.bin'))
    ).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(clone, 'crates', 'core', 'Cargo.toml'), 'utf8')).toBe('[package]')
    expect(await readFile(join(clone, 'source.txt'), 'utf8')).toBe('local uncommitted source')
    expect(await readFile(join(clone, 'dist', 'source.txt'), 'utf8')).toBe(
      'tracked output is source'
    )
    expect(await readFile(join(clone, 'build', 'only-copy.txt'), 'utf8')).toBe(
      'nested local repository'
    )
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('outside')
    expect((await git(['rev-parse', 'HEAD'])).stdout.trim()).toBe(head)
    const temporary = await prepareChatTemporaryFolder(directory, key)
    const copy = join(temporary, 'copy')
    await cp(clone, copy, { recursive: true })
    await rm(join(copy, 'build'), { recursive: true })
    await mkdir(join(copy, 'node_modules'))
    await writeFile(join(copy, 'node_modules', 'cache'), 'disposable')
    const expiry = {
      ...options,
      scope: 'temporary' as const,
      listHeld: () => new Set([key]),
      discardGeneratedOutputs: true,
      expireGitSandboxes: true
    }
    expect(
      (await inspectChatTemporaryStorage(directory, expiry)).map((entry) => entry.path)
    ).toEqual([copy])
    expect(await sweepChatTemporaryStorage(directory, expiry)).toEqual({ removed: 1, failed: 0 })
    await expect(lstat(copy)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('outside')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('refuses a replacement parked directory installed during the final awaited permission check', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-temporary-park-race-'))
  try {
    const original = join(root, 'cache')
    await mkdir(original)
    await writeFile(join(original, 'old'), 'old cache')
    let checks = 0
    const parked = await parkTemporaryEntry(
      root,
      original,
      Infinity,
      temporaryScanBudget(() => false),
      async () => {
        if (++checks === 2) {
          const name = (await readdir(root)).find((name) =>
            /^\.orca-removing-[0-9a-f-]{36}$/.test(name)
          )
          if (!name) {
            throw new Error('No parked directory')
          }
          const target = join(root, name)
          await rename(target, join(root, 'preserved-original'))
          await mkdir(join(target, '.git'), { recursive: true })
          await writeFile(join(target, '.git', 'HEAD'), 'protected replacement')
        }
        return true
      }
    )
    expect(parked).toBeNull()
    expect(await readFile(join(root, 'preserved-original', 'old'), 'utf8')).toBe('old cache')
    expect((await lstat(join(original, '.git'))).isDirectory()).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('never overwrites a concurrent new file when restoring a vetoed parked file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-temporary-restore-race-'))
  try {
    const original = join(root, 'output.log')
    await writeFile(original, 'old data')
    let checks = 0
    const parked = await parkTemporaryEntry(
      root,
      original,
      Infinity,
      temporaryScanBudget(() => false),
      async () => {
        if (++checks === 2) {
          await writeFile(original, 'new concurrent data')
          return false
        }
        return true
      }
    )
    expect(parked).toBeNull()
    expect(await readFile(original, 'utf8')).toBe('new concurrent data')
    const retained = (await readdir(root)).find((name) =>
      /^\.orca-removing-[0-9a-f-]{36}$/.test(name)
    )
    expect(retained).toBeDefined()
    expect(await readFile(join(root, retained ?? ''), 'utf8')).toBe('old data')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('restores an interrupted owned park only after explicit recovery, preserving concurrent originals and unknown parks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-temporary-restart-'))
  try {
    const key = 'd'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    const original = join(folder, 'old-output')
    await mkdir(original)
    await writeFile(join(original, 'value'), 'only copy')
    const parked = await parkTemporaryEntry(
      chatTemporaryRoot(directory),
      original,
      Infinity,
      temporaryScanBudget(() => false),
      () => true
    )
    expect(parked).not.toBeNull()
    const preview = await inspectChatTemporaryParks(directory)
    expect(preview).toHaveLength(1)
    expect(preview[0].originalPath).toBe(original)
    await expect(lstat(original)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await inspectChatTemporaryParks(directory, {}, true)).toEqual([])
    expect(await readFile(join(original, 'value'), 'utf8')).toBe('only copy')
    const secondPark = await parkTemporaryEntry(
      chatTemporaryRoot(directory),
      original,
      Infinity,
      temporaryScanBudget(() => false),
      () => true
    )
    expect(secondPark).not.toBeNull()
    await writeFile(original, 'concurrent replacement')
    const retained = await inspectChatTemporaryParks(directory, {}, true)
    expect(retained).toHaveLength(1)
    expect(await readFile(original, 'utf8')).toBe('concurrent replacement')
    expect(await readFile(join(secondPark ?? '', 'value'), 'utf8')).toBe('only copy')
    await rm(original)
    const options = {
      now: Date.UTC(2100, 0, 1),
      listHeld: () => new Set<string>(),
      canRemoveSession: () => true
    }
    expect(
      (await inspectChatTemporaryStorage(directory, options)).some((row) => row.path === secondPark)
    ).toBe(false)
    expect(await sweepChatTemporaryStorage(directory, options)).toEqual({ removed: 0, failed: 0 })
    expect(await readFile(join(secondPark ?? '', 'value'), 'utf8')).toBe('only copy')
    expect(await inspectChatTemporaryParks(directory)).toHaveLength(1)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('expires an owned removed-chat bare checkout but does not reclassify orphan parks as idle', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-temporary-bare-'))
  try {
    const key = 'c'.repeat(32)
    const folder = await prepareChatTemporaryFolder(directory, key)
    await gitExecFileAsync(['init', '--bare'], { cwd: folder })
    await writeFile(join(folder, 'local-source.txt'), 'source beside Git history')
    const options = {
      now: Date.UTC(2100, 0, 1),
      expireGitSandboxes: true,
      listHeld: () => new Set<string>(),
      canRemoveSession: () => true,
      discardGeneratedOutputs: true,
      isGeneratedOutput: proveTemporaryGeneratedOutput
    }
    expect(await sweepChatTemporaryStorage(directory, options)).toEqual({ removed: 1, failed: 0 })
    await expect(lstat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
    const orphanFolder = await prepareChatTemporaryFolder(directory, 'b'.repeat(32))
    const orphan = join(orphanFolder, '.orca-removing-11111111-1111-1111-1111-111111111111')
    await mkdir(orphan)
    await writeFile(join(orphan, 'value'), 'unverified parked data')
    expect(await inspectChatTemporaryParks(directory)).toMatchObject([
      { path: orphan, reason: 'No verified recovery receipt' }
    ])
    expect(await sweepChatTemporaryStorage(directory, options)).toEqual({ removed: 0, failed: 0 })
    expect(await readFile(join(orphan, 'value'), 'utf8')).toBe('unverified parked data')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
