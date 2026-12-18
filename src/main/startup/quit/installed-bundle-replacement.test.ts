import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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

const appState = vi.hoisted(() => ({ isPackaged: true, appPath: '', version: '1.4.255' }))

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return appState.isPackaged
    },
    getAppPath: () => appState.appPath,
    getVersion: () => appState.version
  }
}))

const dirs: string[] = []

function writeUnpackedBundle(
  dir: string,
  options: { indexHtml?: boolean; version?: string } = {}
): void {
  const unpackedOut = join(dir, 'app.asar.unpacked', 'out')
  if (options.indexHtml !== false) {
    mkdirSync(join(unpackedOut, 'renderer'), { recursive: true })
    writeFileSync(join(unpackedOut, 'renderer', 'index.html'), '<!doctype html>')
  }
  if (options.version !== undefined) {
    mkdirSync(unpackedOut, { recursive: true })
    writeFileSync(join(unpackedOut, 'package.json'), JSON.stringify({ version: options.version }))
  }
}

// The launch identity is module state; each case starts from a fresh launch.
async function launchFromBundle(
  contents: string | Buffer | null,
  options: {
    isPackaged?: boolean
    runningVersion?: string
    unpackedVersion?: string
    indexHtml?: boolean
    recordLaunch?: boolean
  } = {}
) {
  vi.resetModules()
  const dir = mkdtempSync(join(tmpdir(), 'orca-bundle-'))
  dirs.push(dir)
  appState.isPackaged = options.isPackaged ?? true
  appState.version = options.runningVersion ?? '1.4.255'
  appState.appPath = join(dir, 'app.asar')
  if (contents !== null) {
    writeFileSync(appState.appPath, contents)
  }
  writeUnpackedBundle(dir, {
    indexHtml: options.indexHtml,
    version: options.unpackedVersion
  })
  const bundle = await import('./installed-bundle-replacement')
  if (options.recordLaunch !== false) {
    bundle.recordLaunchBundleIdentity()
  }
  return {
    dir,
    isInstalledBundleReplaced: bundle.isInstalledBundleReplaced,
    readInstalledBundleChange: bundle.readInstalledBundleChange,
    inspectInstalledBundleForRecovery: bundle.inspectInstalledBundleForRecovery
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
  const { isInstalledBundleReplaced, inspectInstalledBundleForRecovery } =
    await launchFromBundle('v1')

  rmSync(appState.appPath)

  expect(await isInstalledBundleReplaced()).toBe(false)
  expect(await inspectInstalledBundleForRecovery()).toEqual({
    status: 'incomplete',
    reason: 'missing-files'
  })
})

it('treats current ENOENT as incomplete even when the launch sample also missed', async () => {
  const { inspectInstalledBundleForRecovery } = await launchFromBundle(null)
  expect(await inspectInstalledBundleForRecovery()).toEqual({
    status: 'incomplete',
    reason: 'missing-files'
  })
})

it('reports missing unpacked renderer HTML or missing executable as incomplete', async () => {
  const missingHtml = await launchFromBundle(
    buildAsar({ 'package.json': '{"version":"1.4.255"}' }),
    { indexHtml: false, unpackedVersion: '1.4.255' }
  )
  expect(await missingHtml.inspectInstalledBundleForRecovery()).toEqual({
    status: 'incomplete',
    reason: 'missing-files'
  })

  const intact = await launchFromBundle(buildAsar({ 'package.json': '{"version":"1.4.255"}' }), {
    unpackedVersion: '1.4.255'
  })
  expect(
    await intact.inspectInstalledBundleForRecovery({
      execPath: join(intact.dir, 'missing-orca.exe')
    })
  ).toEqual({
    status: 'incomplete',
    reason: 'missing-files'
  })
})

it('detects a same-version rename as replaced when disk files stay coherent', async () => {
  const { dir, inspectInstalledBundleForRecovery } = await launchFromBundle(
    buildAsar({ 'package.json': '{"version":"1.4.255"}' }),
    { unpackedVersion: '1.4.255' }
  )
  expect(await inspectInstalledBundleForRecovery()).toEqual({ status: 'ok' })

  const staged = join(dir, 'app.asar.rebuilt')
  writeFileSync(
    staged,
    buildAsar({ README: 'rebuilt same version', 'package.json': '{"version":"1.4.255"}' })
  )
  renameSync(staged, appState.appPath)

  expect(await inspectInstalledBundleForRecovery()).toEqual({ status: 'replaced' })
})

it('reports split disk versions between app.asar and app.asar.unpacked as incomplete', async () => {
  const { dir, inspectInstalledBundleForRecovery } = await launchFromBundle(
    buildAsar({ 'package.json': '{"version":"1.4.255"}' }),
    { unpackedVersion: '1.4.256' }
  )

  expect(await inspectInstalledBundleForRecovery()).toEqual({
    status: 'incomplete',
    reason: 'version-mismatch'
  })

  // Even after a witnessed rename of app.asar, split disk versions remain incomplete.
  const staged = join(dir, 'app.asar.partial')
  writeFileSync(staged, buildAsar({ extra: '123', 'package.json': '{"version":"1.4.255"}' }))
  renameSync(staged, appState.appPath)
  expect(await inspectInstalledBundleForRecovery()).toEqual({
    status: 'incomplete',
    reason: 'version-mismatch'
  })
})

it('reports permanent launch version mismatch without a witnessed swap as stale', async () => {
  const stale = await launchFromBundle(buildAsar({ 'package.json': '{"version":"1.4.256"}' }), {
    runningVersion: '1.4.255',
    unpackedVersion: '1.4.256'
  })
  expect(await stale.inspectInstalledBundleForRecovery()).toEqual({ status: 'stale' })

  // Without the optional CLI stamp alone, disk files stay ok rather than guessing stale.
  const noStamp = await launchFromBundle(buildAsar({ 'package.json': '{"version":"1.4.256"}' }), {
    runningVersion: '1.4.255'
  })
  expect(await noStamp.inspectInstalledBundleForRecovery()).toEqual({ status: 'ok' })

  // Coherent matching files after a missed launch sample stay ok.
  const coherent = await launchFromBundle(buildAsar({ 'package.json': '{"version":"1.4.255"}' }), {
    runningVersion: '1.4.255',
    unpackedVersion: '1.4.255',
    recordLaunch: false
  })
  expect(await coherent.inspectInstalledBundleForRecovery()).toEqual({ status: 'ok' })
})
