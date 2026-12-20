import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveAppImageExtractedRootAsync } from '../../cli/appimage/appimage-extracted-resources'
import { resolveRustPtyHostBinaryCandidates, rustPtyHostCandidates } from './rust-pty-binary-path'

const APP_VERSION = '1.4.316'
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
  'ORCA_APP_VERSION',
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

function writeExecutable(file: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '#!/bin/sh\nexit 0\n')
  chmodSync(file, 0o755)
}

async function setupAppImageFixture(
  state: 'complete' | 'incomplete' | 'mismatched' = 'complete'
): Promise<{
  appImagePath: string
  extractedHostPath: string
}> {
  const root = mkdtempSync(join(tmpdir(), 'orca-rust-pty-appimage-'))
  tempRoots.push(root)
  const appImagePath = join(root, 'orca.AppImage')
  writeFileSync(appImagePath, 'appimage payload')
  delete process.env.APPIMAGE
  delete process.env.ORCA_TERMINAL_HOST_BIN
  process.env.XDG_CACHE_HOME = join(root, 'cache')
  process.env.ORCA_APPIMAGE_SOURCE_PATH = appImagePath
  process.env.ORCA_APP_VERSION = APP_VERSION
  const generationRoot = (await resolveAppImageExtractedRootAsync({ appImagePath }))!.rootPath
  const resources = join(generationRoot, 'resources')
  const extractedHostPath = join(resources, 'bin', 'orca-terminal-host')
  if (state === 'incomplete') {
    return { appImagePath, extractedHostPath }
  }
  writeExecutable(join(resources, 'bin', 'orca-ide'))
  writeExecutable(extractedHostPath)
  const packageJsonPath = join(resources, 'app.asar.unpacked', 'out', 'package.json')
  mkdirSync(dirname(packageJsonPath), { recursive: true })
  writeFileSync(
    packageJsonPath,
    JSON.stringify({ version: state === 'mismatched' ? '1.4.317' : APP_VERSION })
  )
  return { appImagePath, extractedHostPath }
}

describe.skipIf(process.platform !== 'linux')('rustPtyHostCandidates on Linux AppImage', () => {
  it('spawns from the extracted copy instead of the daemon mount once it exists', async () => {
    const { extractedHostPath } = await setupAppImageFixture('complete')
    expect(await resolveRustPtyHostBinaryCandidates(layout)).toEqual([extractedHostPath])
    const candidates = rustPtyHostCandidates(layout)
    expect(candidates.some((candidate) => candidate.startsWith(mountRoot))).toBe(false)
  })

  it('never offers a mount-backed host while the extracted copy is still being unpacked', async () => {
    await setupAppImageFixture('incomplete')
    const candidates = rustPtyHostCandidates(layout)
    expect(candidates.some((candidate) => candidate.startsWith(mountRoot))).toBe(false)
    expect(await resolveRustPtyHostBinaryCandidates(layout)).toEqual([])
  })

  it('skips an extracted generation stamped for a different app version', async () => {
    await setupAppImageFixture('mismatched')
    expect(await resolveRustPtyHostBinaryCandidates(layout)).toEqual([])
    const candidates = rustPtyHostCandidates(layout)
    expect(candidates.some((candidate) => candidate.startsWith(mountRoot))).toBe(false)
  })
})
