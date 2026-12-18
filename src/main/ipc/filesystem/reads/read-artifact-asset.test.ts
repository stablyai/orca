import {
  access,
  chmod,
  link,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as fs from '../../../filesystem/asar-transparent-fs'
import { noteWslDistroMayHaveStopped } from '../../../wsl/discovery/wsl-background-distro-gate'
import * as wsl from '../../../wsl/filesystem/wsl-unc-access-gate'
import * as fileIO from '../../../filesystem/local-file-io/local-regular-file-read'
import { readArtifactAsset } from './read-artifact-asset'

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'orca-local-html-'))
  await mkdir(join(folder, 'img'))
  await writeFile(join(folder, 'index.html'), '<img src="img/x.png">')
  await writeFile(join(folder, 'img', 'x.png'), 'original')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(folder, { recursive: true, force: true })
})

function read(relativePath: string, maxBytes = 8) {
  return readArtifactAsset({ documentPath: join(folder, 'index.html'), relativePath, maxBytes })
}

it('reads only bounded regular assets beside a standalone document', async () => {
  expect(await read('img/x.png')).toEqual(new TextEncoder().encode('original'))
  expect(await read('img/x.png', 7)).toBeNull()
  expect(await read('img/../img/x.png')).toBeNull()
  await link(join(folder, 'img', 'x.png'), join(folder, 'other.png'))
  expect(await read('other.png')).toBeNull()
})

it('does not touch the filesystem when the mapped drive belongs to a stopped distro', async () => {
  vi.spyOn(wsl, 'guardWslUncPathAccess').mockRejectedValueOnce(
    new wsl.WslDistroStoppedError('Ubuntu')
  )
  const resolvePath = vi.spyOn(fs, 'realpath')
  const stat = vi.spyOn(fs, 'lstatBigInt')
  expect(await read('img/x.png')).toBeNull()
  expect(resolvePath).not.toHaveBeenCalled()
  expect(stat).not.toHaveBeenCalled()
})

it('does not start the first lookup if a stop arrives during drive admission', async () => {
  const tripwire = wsl.wslStopTripwireForPath
  vi.spyOn(wsl, 'wslStopTripwireForPath').mockImplementationOnce((path, _, since) => {
    noteWslDistroMayHaveStopped('AssetAdmission')
    return tripwire(path, 'AssetAdmission', since)
  })
  const resolvePath = vi.spyOn(fs, 'realpath')
  expect(await read('img/x.png')).toBeNull()
  expect(resolvePath).not.toHaveBeenCalled()
})

it('does not touch the document after its distro stops during path resolution', async () => {
  const tripwire = wsl.wslStopTripwireForPath
  vi.spyOn(wsl, 'wslStopTripwireForPath').mockImplementationOnce((path, _, since) =>
    tripwire(path, 'AssetLookup', since)
  )
  const resolvePath = fs.realpath
  vi.spyOn(fs, 'realpath').mockImplementationOnce(async (path) => {
    const resolved = await resolvePath(path)
    noteWslDistroMayHaveStopped('AssetLookup')
    return resolved
  })
  const stat = vi.spyOn(fs, 'lstatBigInt')
  expect(await read('img/x.png')).toBeNull()
  expect(stat).not.toHaveBeenCalled()
})

it.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)(
  'reads known files under search-only directories',
  async () => {
    const img = join(folder, 'img')
    try {
      await chmod(img, 0o111)
      await chmod(folder, 0o111)
      expect(await read('img/x.png')).toEqual(new TextEncoder().encode('original'))
    } finally {
      await chmod(folder, 0o700)
      await chmod(img, 0o700)
    }
  }
)

it('accepts case differences only when both names resolve on the host filesystem', async () => {
  const bytes = new TextEncoder().encode('original')
  expect(await read('img/x.png')).toEqual(bytes)
  const alternate = await access(join(folder, 'IMG', 'X.PNG')).then(
    () => true,
    () => false
  )
  expect(await read('IMG/X.PNG')).toEqual(alternate ? bytes : null)
})

it.skipIf(process.platform === 'win32')(
  'refuses links to files and directories within the folder',
  async () => {
    await symlink('img', join(folder, 'alias'))
    await symlink('img/x.png', join(folder, 'alias.png'))
    expect(await read('alias/x.png')).toBeNull()
    expect(await read('alias.png')).toBeNull()
  }
)

it('rejects a same-size replacement even when the open handle can still read the original', async () => {
  const readBytes = fileIO.readFileHandleBytes
  vi.spyOn(fileIO, 'readFileHandleBytes').mockImplementationOnce(async (...args) => {
    const path = join(folder, 'img', 'x.png')
    await rename(path, join(folder, 'moved.png'))
    await writeFile(path, 'replaced')
    return readBytes(...args)
  })
  expect(await read('img/x.png')).toBeNull()
})

it.skipIf(process.platform === 'win32')(
  'rejects a temporary symlink swap even after the original directory is restored',
  async () => {
    const readBytes = fileIO.readFileHandleBytes
    let restored = false
    vi.spyOn(fileIO, 'readFileHandleBytes').mockImplementationOnce(async (...args) => {
      const img = join(folder, 'img')
      const moved = join(folder, 'moved')
      await rename(img, moved)
      await symlink('moved', img)
      const bytes = await readBytes(...args)
      await rm(img)
      await rename(moved, img)
      restored = true
      return bytes
    })
    expect(await read('img/x.png')).toBeNull()
    expect(restored).toBe(true)
  }
)
