import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetUnregisteredWslDistro } from './distro-catalog'
import {
  explainUnregisteredWslDistroRead,
  WslDistroNotInstalledError
} from './wsl-distro-unregistered-read'
import { WslDistroStoppedError } from '../filesystem/wsl-unc-access-gate'

vi.mock('./distro-catalog', () => ({ forgetUnregisteredWslDistro: vi.fn() }))

const PATH = '\\\\wsl.localhost\\Ubuntu\\home\\u\\project'
const registered =
  (...names: string[]) =>
  () =>
    Promise.resolve(
      names.map((distro, index) => ({
        id: `id-${index}`,
        distro,
        version: 2 as const
      }))
    )

beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(forgetUnregisteredWslDistro).mockClear()
})

describe('explainUnregisteredWslDistroRead', () => {
  it('names a distro the registry no longer lists as not installed', async () => {
    const error = await explainUnregisteredWslDistroRead(
      PATH,
      new WslDistroStoppedError('Ubuntu'),
      registered('Debian')
    )
    expect(error).toBeInstanceOf(WslDistroNotInstalledError)
    expect(error).toHaveProperty('message', "WSL distro 'Ubuntu' is not installed.")
    expect(forgetUnregisteredWslDistro).toHaveBeenCalledWith('Ubuntu')
  })

  it('keeps the not-running refusal for a stopped distro that is still registered', async () => {
    const stopped = new WslDistroStoppedError('Ubuntu')
    expect(await explainUnregisteredWslDistroRead(PATH, stopped, registered('ubuntu'))).toBe(
      stopped
    )
  })

  it('treats an unreadable or empty registry read as unknown', async () => {
    const stopped = new WslDistroStoppedError('Ubuntu')
    expect(await explainUnregisteredWslDistroRead(PATH, stopped, () => Promise.resolve(null))).toBe(
      stopped
    )
    expect(await explainUnregisteredWslDistroRead(PATH, stopped, registered())).toBe(stopped)
    expect(forgetUnregisteredWslDistro).not.toHaveBeenCalled()
  })

  it('never asks the registry for a Windows path', async () => {
    const read = vi.fn(registered('Debian'))
    const failure = new Error('ENOENT')
    expect(await explainUnregisteredWslDistroRead('C:\\src\\a', failure, read)).toBe(failure)
    expect(read).not.toHaveBeenCalled()
  })
})
