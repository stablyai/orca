import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readWslMirroredNetworking,
  wslConfigSelectsMirroredNetworking
} from './wsl-mirrored-networking'

const WINDOWS_11 = '10.0.26100'

describe('wslConfigSelectsMirroredNetworking', () => {
  it('reads networkingMode from [wsl2], else [experimental]', () => {
    expect(wslConfigSelectsMirroredNetworking('[wsl2]\r\nnetworkingMode=mirrored\r\n')).toBe(true)
    expect(wslConfigSelectsMirroredNetworking('[wsl2]\nNetworkingMode = Mirrored')).toBe(true)
    expect(wslConfigSelectsMirroredNetworking('[experimental]\nnetworkingMode=mirrored')).toBe(true)
    expect(
      wslConfigSelectsMirroredNetworking(
        '[experimental]\nnetworkingMode=mirrored\n[wsl2]\nnetworkingMode=nat'
      )
    ).toBe(false)
  })

  it('treats anything else as NAT', () => {
    expect(wslConfigSelectsMirroredNetworking('')).toBe(false)
    expect(wslConfigSelectsMirroredNetworking('[wsl2]\nnetworkingMode=nat')).toBe(false)
    expect(wslConfigSelectsMirroredNetworking('[wsl2]\n# networkingMode=mirrored')).toBe(false)
    expect(wslConfigSelectsMirroredNetworking('[boot]\nnetworkingMode=mirrored')).toBe(false)
    expect(wslConfigSelectsMirroredNetworking('networkingMode=mirrored')).toBe(false)
    expect(wslConfigSelectsMirroredNetworking('[wsl2]\nnetworkingMode=mirrored # x')).toBe(false)
  })
})

describe('readWslMirroredNetworking', () => {
  const dirs: string[] = []
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function configFile(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'wslconfig-'))
    dirs.push(dir)
    return join(dir, '.wslconfig')
  }

  it('re-reads the file when it changes', async () => {
    const path = await configFile()
    await writeFile(path, '[wsl2]\nnetworkingMode=mirrored\n')
    await expect(readWslMirroredNetworking(path, WINDOWS_11)).resolves.toBe(true)
    await writeFile(path, '[wsl2]\nnetworkingMode=nat\n')
    await utimes(path, new Date(2_000_000_000_000), new Date(2_000_000_000_000))
    await expect(readWslMirroredNetworking(path, WINDOWS_11)).resolves.toBe(false)
  })

  it('is NAT without the file or before Windows 11 22H2', async () => {
    const path = await configFile()
    await expect(readWslMirroredNetworking(path, WINDOWS_11)).resolves.toBe(false)
    await writeFile(path, '[wsl2]\nnetworkingMode=mirrored\n')
    await expect(readWslMirroredNetworking(path, '10.0.19045')).resolves.toBe(false)
  })
})
