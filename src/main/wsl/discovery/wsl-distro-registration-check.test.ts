import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslDistroRegistration } from './wsl-distro-registry-id'

vi.mock('./distro-catalog', () => ({ forgetUnregisteredWslDistro: vi.fn() }))

const registered = (...names: string[]): WslDistroRegistration[] =>
  names.map((distro, index) => ({ id: `id-${index}`, distro, version: 2 }))

// Fresh module state per test: the shared read is process-wide.
async function load() {
  vi.resetModules()
  const check = await import('./wsl-distro-registration-check')
  const { forgetUnregisteredWslDistro } = await import('./distro-catalog')
  return { ...check, forgetUnregisteredWslDistro }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('confirmUnregisteredWslDistro', () => {
  it('forgets a distro only on a good read that does not list it', async () => {
    const { confirmUnregisteredWslDistro, forgetUnregisteredWslDistro } = await load()
    expect(
      await confirmUnregisteredWslDistro('Ubuntu', () => Promise.resolve(registered('Debian')))
    ).toBe(true)
    expect(forgetUnregisteredWslDistro).toHaveBeenCalledWith('Ubuntu')
  })

  it('never forgets a registered distro, or one an unreadable or empty read cannot place', async () => {
    const { confirmUnregisteredWslDistro, forgetUnregisteredWslDistro } = await load()
    for (const read of [
      () => Promise.resolve(registered('ubuntu')),
      () => Promise.resolve(null),
      () => Promise.reject(new Error('reg.exe failed')),
      () => Promise.resolve(registered())
    ]) {
      expect(await confirmUnregisteredWslDistro('Ubuntu', read)).toBe(false)
    }
    expect(forgetUnregisteredWslDistro).not.toHaveBeenCalled()
  })
})

describe('readWslDistroRegistrationsShared', () => {
  it('serves ten concurrent failures from one reg.exe read, and reads again after the TTL', async () => {
    const { isWslDistroKnownUnregistered, readWslDistroRegistrationsShared } = await load()
    let now = 0
    const read = vi.fn(() => Promise.resolve(registered('Debian')))
    const shared = () => readWslDistroRegistrationsShared(() => now, read)
    const answers = await Promise.all(
      Array.from({ length: 10 }, () => isWslDistroKnownUnregistered('Ubuntu', shared))
    )
    expect(answers).toEqual(Array(10).fill(true))
    expect(read).toHaveBeenCalledTimes(1)
    now = 15_000
    await shared()
    expect(read).toHaveBeenCalledTimes(2)
  })
})

describe('readWslDistroRegistrationsShared', () => {
  it('reuses a failed read for the unregistered check, but retries it for retryFailed callers', async () => {
    const { readWslDistroRegistrationsShared } = await load()
    const now = (): number => 1_000
    const read = vi
      .fn<() => Promise<WslDistroRegistration[] | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(registered('Ubuntu'))
    expect(await readWslDistroRegistrationsShared(now, read)).toBeNull()
    // The unregistered check keeps sharing the unknown answer for its TTL.
    expect(await readWslDistroRegistrationsShared(now, read)).toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
    expect(
      await readWslDistroRegistrationsShared(now, read, 60_000, { retryFailed: true })
    ).toEqual(registered('Ubuntu'))
    expect(read).toHaveBeenCalledTimes(2)
  })
})
