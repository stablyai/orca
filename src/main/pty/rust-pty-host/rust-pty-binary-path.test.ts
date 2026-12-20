import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  appImageCacheKeyFromStats,
  appImageNamespaceKey
} from '../../../shared/desktop-distribution/appimage/appimage-cache-identity'
import { resolveRustPtyHostBinaryCandidates, rustPtyHostCandidates } from './rust-pty-binary-path'

const mountRoot = '/tmp/.mount_orca-Test01'
const layout = {
  isPackaged: true,
  resourcesPath: join(mountRoot, 'resources'),
  moduleDir: join(mountRoot, 'resources/app.asar.unpacked/out/main')
}
const ENV_KEYS = [
  'XDG_CACHE_HOME',
  'APPIMAGE',
  'ORCA_APPIMAGE_SOURCE_PATH',
  'ORCA_TERMINAL_HOST_BIN'
] as const
const savedEnv = new Map<string, string | undefined>()
const tempRoots: string[] = []

for (const key of ENV_KEYS) {
  savedEnv.set(key, process.env[key])
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key)
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function setupAppImageFixture(withExtractedCopy: boolean): {
  appImagePath: string
  extractedHostPath: string
} {
  const root = mkdtempSync(join(tmpdir(), 'orca-rust-pty-appimage-'))
  tempRoots.push(root)
  const appImagePath = join(root, 'orca.AppImage')
  writeFileSync(appImagePath, 'appimage payload')
  const cacheRoot = join(root, 'cache')
  const generationRoot = join(
    cacheRoot,
    'orca',
    'appimage',
    appImageNamespaceKey(appImagePath),
    appImageCacheKeyFromStats(lstatSync(appImagePath))
  )
  const extractedHostPath = join(generationRoot, 'resources', 'bin', 'orca-terminal-host')
  if (withExtractedCopy) {
    mkdirSync(join(generationRoot, 'resources', 'bin'), { recursive: true })
    writeFileSync(extractedHostPath, '#!/bin/sh\nexit 0\n')
    chmodSync(extractedHostPath, 0o755)
  }
  delete process.env.APPIMAGE
  delete process.env.ORCA_TERMINAL_HOST_BIN
  process.env.XDG_CACHE_HOME = cacheRoot
  process.env.ORCA_APPIMAGE_SOURCE_PATH = appImagePath
  return { appImagePath, extractedHostPath }
}

describe.skipIf(process.platform !== 'linux')('rustPtyHostCandidates on Linux AppImage', () => {
  it('spawns from the extracted copy instead of the daemon mount once it exists', async () => {
    const { extractedHostPath } = setupAppImageFixture(true)
    expect(await resolveRustPtyHostBinaryCandidates(layout)).toEqual([extractedHostPath])
    const candidates = rustPtyHostCandidates(layout)
    expect(candidates.some((candidate) => candidate.startsWith(mountRoot))).toBe(false)
  })

  it('never offers a mount-backed host while the extracted copy is still being unpacked', async () => {
    setupAppImageFixture(false)
    const candidates = rustPtyHostCandidates(layout)
    expect(candidates.some((candidate) => candidate.startsWith(mountRoot))).toBe(false)
    expect(await resolveRustPtyHostBinaryCandidates(layout)).toEqual([])
  })
})
