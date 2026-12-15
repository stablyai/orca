import { describe, expect, it, vi } from 'vitest'
import type { WslDistroRegistration } from './wsl-distro-registry-id'
import {
  explainUnregisteredWslDistroRead,
  WslDistroNotInstalledError
} from './wsl-distro-unregistered-read'
import {
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../filesystem/wsl-unc-access-gate'

vi.mock('./distro-catalog', () => ({ forgetUnregisteredWslDistro: vi.fn() }))

const gone = vi.fn(() =>
  Promise.resolve<WslDistroRegistration[]>([{ id: 'a', distro: 'Debian', version: 2 }])
)

describe('explainUnregisteredWslDistroRead', () => {
  it('names a stopped or unverifiable distro the registry no longer lists as not installed', async () => {
    for (const refusal of [
      new WslDistroStoppedError('Ubuntu'),
      new WslDistroUnverifiableError('Ubuntu')
    ]) {
      const error = await explainUnregisteredWslDistroRead(refusal, { read: gone })
      expect(error).toBeInstanceOf(WslDistroNotInstalledError)
      expect(error).toHaveProperty('message', "WSL distro 'Ubuntu' is not installed.")
    }
  })

  it('keeps the not-running refusal for a distro still registered', async () => {
    const stopped = new WslDistroStoppedError('Ubuntu')
    const read = () => Promise.resolve([{ id: 'a', distro: 'Ubuntu', version: 2 as const }])
    expect(await explainUnregisteredWslDistroRead(stopped, { read })).toBe(stopped)
  })

  it('passes a deleted folder, and any remote read, through without asking the registry', async () => {
    gone.mockClear()
    const missing = Object.assign(new Error('ENOENT: no such file or directory'), {
      code: 'ENOENT'
    })
    expect(await explainUnregisteredWslDistroRead(missing, { read: gone })).toBe(missing)
    const stopped = new WslDistroStoppedError('Ubuntu')
    expect(
      await explainUnregisteredWslDistroRead(stopped, { connectionId: 'ssh-1', read: gone })
    ).toBe(stopped)
    expect(gone).not.toHaveBeenCalled()
  })
})
