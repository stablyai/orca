import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

function buildAsar(files: Record<string, string>): Buffer {
  const blobs = Object.entries(files).map(([name, text]) => [name, Buffer.from(text)] as const)
  let offset = 0
  const entries: Record<string, { offset: string; size: number }> = {}
  for (const [name, blob] of blobs) {
    entries[name] = { offset: String(offset), size: blob.length }
    offset += blob.length
  }
  const json = Buffer.from(JSON.stringify({ files: entries }))
  const padded = Math.ceil((4 + json.length) / 4) * 4
  const headerPickleSize = 4 + padded
  const header = Buffer.alloc(8 + headerPickleSize)
  header.writeUInt32LE(4, 0)
  header.writeUInt32LE(headerPickleSize, 4)
  header.writeUInt32LE(padded, 8)
  header.writeUInt32LE(json.length, 12)
  json.copy(header, 16)
  return Buffer.concat([header, ...blobs.map(([, blob]) => blob)])
}

const appState = vi.hoisted(() => ({ appPath: '', version: '1.4.255' }))

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getAppPath: () => appState.appPath,
    getVersion: () => appState.version
  }
}))

const dirs: string[] = []

// The launch identity is module state; each case starts from a fresh launch.
async function launchFromBundle(contents: string | Buffer) {
  vi.resetModules()
  const dir = mkdtempSync(join(tmpdir(), 'orca-bundle-'))
  dirs.push(dir)
  appState.appPath = join(dir, 'app.asar')
  writeFileSync(appState.appPath, contents)
  const bundle = await import('./installed-bundle-replacement')
  bundle.recordLaunchBundleIdentity()
  return {
    dir,
    isInstalledBundleReplaced: bundle.isInstalledBundleReplaced,
    readInstalledBundleChange: bundle.readInstalledBundleChange
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('reports a bundle renamed over the running one, but not one left untouched', async () => {
  const { dir, isInstalledBundleReplaced, readInstalledBundleChange } = await launchFromBundle(
    buildAsar({ 'package.json': '{"version":"1.4.255"}' })
  )

  expect(await isInstalledBundleReplaced()).toBe(false)
  expect(await readInstalledBundleChange()).toEqual({
    changed: false,
    runningVersion: '1.4.255',
    installedVersion: '1.4.255'
  })

  // Package managers stage the new archive beside the old one, then rename it over the path.
  const staged = join(dir, 'app.asar.new')
  writeFileSync(
    staged,
    buildAsar({ LICENSE: 'x'.repeat(200), 'package.json': '{"version":"1.4.256"}' })
  )
  renameSync(staged, appState.appPath)

  expect(await isInstalledBundleReplaced()).toBe(true)
  expect(await readInstalledBundleChange()).toEqual({
    changed: true,
    runningVersion: '1.4.255',
    installedVersion: '1.4.256'
  })
})

it('does not report a bundle missing mid-install, since a restart could not relaunch', async () => {
  const { isInstalledBundleReplaced } = await launchFromBundle('v1')

  rmSync(appState.appPath)

  expect(await isInstalledBundleReplaced()).toBe(false)
})
