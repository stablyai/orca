import { constants } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as asarTransparentFs from '../../filesystem/asar-transparent-fs'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  createLocalFilesystemProvider,
  type LocalFilesystemProviderOptions
} from './local-provider'

// Electron's patched fs treats a *.asar as a directory; vitest's fs is not patched, so pin the route.
vi.mock('../../filesystem/asar-transparent-fs', async (importOriginal) => {
  const actual = await importOriginal<typeof asarTransparentFs>()
  return { ...actual, copyFile: vi.fn(actual.copyFile), rm: vi.fn(actual.rm) }
})

const directories: string[] = []

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

async function temporaryDirectory(): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'orca-local-provider-copy-')))
  directories.push(directory)
  return directory
}

// Stands in for the auth layer: the leaf is followed unless the caller asks to keep the link.
function authorizeWithin(root: string): LocalFilesystemProviderOptions['resolveAuthorizedPath'] {
  return async (targetPath, _store, options = {}) => {
    const resolved = options.preserveSymlink ? targetPath : await realpath(targetPath)
    if (!resolved.startsWith(root + sep)) {
      throw new Error('Access denied')
    }
    return resolved
  }
}

describe.skipIf(process.platform === 'win32')('local filesystem provider copy', () => {
  it('refuses to copy through a workspace symlink that points outside the workspace', async () => {
    const root = await temporaryDirectory()
    const outside = await temporaryDirectory()
    await writeFile(join(outside, 'secret'), 'secret')
    await symlink(join(outside, 'secret'), join(root, 'link'))
    const provider = createLocalFilesystemProvider({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub authorizer ignores the store.
      requireStore: () => ({}) as RuntimeStore,
      resolveAuthorizedPath: authorizeWithin(root)
    })

    await expect(provider.copy(join(root, 'link'), join(root, 'copy'))).rejects.toThrow(
      'Access denied'
    )
    await expect(readFile(join(root, 'copy'), 'utf8')).rejects.toThrow()
  })

  it('still copies through a symlink that stays inside the workspace', async () => {
    const root = await temporaryDirectory()
    await writeFile(join(root, 'file'), 'content')
    await symlink(join(root, 'file'), join(root, 'link'))
    const provider = createLocalFilesystemProvider({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub authorizer ignores the store.
      requireStore: () => ({}) as RuntimeStore,
      resolveAuthorizedPath: authorizeWithin(root)
    })

    await provider.copy(join(root, 'link'), join(root, 'copy'))

    expect(await readFile(join(root, 'copy'), 'utf8')).toBe('content')
  })

  it('copies and deletes through the archive-transparent fs', async () => {
    const root = await temporaryDirectory()
    await writeFile(join(root, 'app.asar'), 'archive')
    const provider = createLocalFilesystemProvider({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub authorizer ignores the store.
      requireStore: () => ({}) as RuntimeStore,
      resolveAuthorizedPath: authorizeWithin(root)
    })

    await provider.copy(join(root, 'app.asar'), join(root, 'copy.asar'))
    await provider.deletePath(join(root, 'app.asar'))

    expect(asarTransparentFs.copyFile).toHaveBeenCalledWith(
      join(root, 'app.asar'),
      join(root, 'copy.asar'),
      constants.COPYFILE_EXCL
    )
    expect(asarTransparentFs.rm).toHaveBeenCalledWith(join(root, 'app.asar'), {
      recursive: false,
      force: true
    })
    expect(await readFile(join(root, 'copy.asar'), 'utf8')).toBe('archive')
  })
})
