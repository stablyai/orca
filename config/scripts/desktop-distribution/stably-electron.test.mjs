import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const {
  findStablyElectron,
  prepareStablyElectron,
  stablyElectronDist
} = require('../../stably-electron.cjs')
const { electronVersion } = require('../../stably-electron-release.json')

let cache
beforeEach(() => {
  cache = mkdtempSync(join(tmpdir(), 'stably-electron-'))
  vi.stubEnv('ELECTRON_CACHE', cache)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(cache, { recursive: true, force: true })
})

it('packages stock Electron only while there is no build of its version', () => {
  expect(findStablyElectron('linux', 'x64', '999.0.0')).toBeNull()
  expect(() => findStablyElectron('linux', 'mips', electronVersion)).toThrow('no checksum')
})

it('has a build for everything that Orca is released for', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const arch of ['x64', 'arm64']) {
      expect(findStablyElectron(platform, arch, electronVersion).sha256).toMatch(/^[0-9a-f]{64}$/)
    }
  }
})

it('fails the build instead of packaging a download that is not the pinned one', async () => {
  vi.stubGlobal('fetch', async () => new Response('something else'))
  const options = { electronVersion, retryDelaysMs: [0, 0] }
  await expect(prepareStablyElectron('linux', 'x64', options)).rejects.toThrow('SHA-256')
  expect(stablyElectronDist({ platformName: 'linux', arch: 'x64' })).toBeNull()
  expect(readdirSync(cache, { recursive: true }).filter((name) => name.includes('.zip'))).toEqual(
    []
  )
})
