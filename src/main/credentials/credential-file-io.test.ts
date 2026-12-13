import type * as FsPromisesModule from 'node:fs/promises'
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const renameFailure = vi.hoisted((): { next: Error | null } => ({ next: null }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromisesModule>()
  return {
    ...actual,
    rename: vi.fn((from: string, to: string) => {
      const failure = renameFailure.next
      renameFailure.next = null
      return failure ? Promise.reject(failure) : actual.rename(from, to)
    })
  }
})

vi.mock('../../shared/secure-storage/windows-credential-file-io', async () => {
  const actual = await vi.importActual<typeof FsPromisesModule>('node:fs/promises')
  return {
    createWindowsCredentialStage: vi.fn(async (temp: string, data: string | Buffer) => {
      await actual.writeFile(temp, data)
      return true
    }),
    hardenWindowsCredentialPath: vi.fn(async () => true)
  }
})

import { replaceCredentialMetadataFile, stageCredentialFile } from './credential-file-io'

const originalPlatform = process.platform

describe('credential file staging', () => {
  let dir = ''

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-credential-metadata-'))
  })

  afterEach(async () => {
    renameFailure.next = null
    Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    await rm(dir, { recursive: true, force: true })
  })

  it('replaces a regular file and keeps the original when staging fails', async () => {
    const path = join(dir, 'registry.json')
    await writeFile(path, '{"version":1}')

    await replaceCredentialMetadataFile(path, '{"version":2}')
    expect(await readFile(path, 'utf-8')).toBe('{"version":2}')

    renameFailure.next = Object.assign(new Error('no space left'), { code: 'ENOSPC' })
    await expect(replaceCredentialMetadataFile(path, '{"version":3}')).rejects.toThrow(
      'no space left'
    )
    expect(await readFile(path, 'utf-8')).toBe('{"version":2}')
    expect(await readdir(dir)).toEqual(['registry.json'])
  })

  it('publishes exactly one concurrent exclusive credential and removes both stage files', async () => {
    const path = join(dir, '.env')
    const contents = ['first-key', 'second-key']
    const results = await Promise.allSettled(
      contents.map((value) => stageCredentialFile(path, value, { exclusive: true }))
    )
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'EEXIST' }
    })
    expect(await readFile(path, 'utf8')).toBe(
      contents[results.findIndex((result) => result.status === 'fulfilled')]
    )
    expect(await readdir(dir)).toEqual(['.env'])
  })

  it.skipIf(process.platform === 'win32')(
    'keeps a symlinked path as a link and updates its target',
    async () => {
      const target = join(dir, 'dotfiles-registry.json')
      const path = join(dir, 'registry.json')
      await writeFile(target, '{"version":1}')
      await symlink(target, path)

      await replaceCredentialMetadataFile(path, '{"version":2}')

      expect((await lstat(path)).isSymbolicLink()).toBe(true)
      expect(await readlink(path)).toBe(target)
      expect(await readFile(target, 'utf-8')).toBe('{"version":2}')
    }
  )

  it('rechecks the publish fence before each Windows rename retry', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const path = join(dir, 'registry.json')
    await writeFile(path, '{"version":1}')
    renameFailure.next = Object.assign(new Error('locked'), { code: 'EBUSY' })
    const shouldPublish = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)

    await expect(stageCredentialFile(path, '{"version":2}', { shouldPublish })).resolves.toBe(false)

    expect(shouldPublish).toHaveBeenCalledTimes(2)
    expect(await readFile(path, 'utf-8')).toBe('{"version":1}')
    expect(await readdir(dir)).toEqual(['registry.json'])
  })
})
