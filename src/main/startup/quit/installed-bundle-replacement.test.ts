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

// The launch identity is module state; each case starts from a fresh launch.
async function launchFromBundle(
  contents: string | Buffer | null,
  options: {
    runningVersion?: string
    unpackedVersion?: string
    indexHtml?: boolean
    recordLaunch?: boolean
  } = {}
) {
  vi.resetModules()
  const dir = mkdtempSync(join(tmpdir(), 'orca-bundle-'))
  dirs.push(dir)
  appState.version = options.runningVersion ?? '1.4.255'
  appState.appPath = join(dir, 'app.asar')
  if (contents !== null) {
    writeFileSync(appState.appPath, contents)
  }
  const unpackedOut = join(dir, 'app.asar.unpacked', 'out')
  if (options.indexHtml !== false) {
    mkdirSync(join(unpackedOut, 'renderer'), { recursive: true })
    writeFileSync(join(unpackedOut, 'renderer', 'index.html'), '<!doctype html>')
  }
  if (options.unpackedVersion !== undefined) {
    mkdirSync(unpackedOut, { recursive: true })
    writeFileSync(
      join(unpackedOut, 'package.json'),
      JSON.stringify({ version: options.unpackedVersion })
    )
  }
  const bundle = await import('./installed-bundle-replacement')
  if (options.recordLaunch !== false) {
    bundle.recordLaunchBundleIdentity()
  }
  return { dir, ...bundle }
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

const swapAsar = (dir: string, buf: Buffer) => {
  const staged = join(dir, 'app.asar.next')
  writeFileSync(staged, buf)
  renameSync(staged, appState.appPath)
}

it('reports missing files (including missing at launch, missing HTML, or missing exe) as incomplete', async () => {
  const missing = { status: 'incomplete', reason: 'missing-files' }
  const v255 = buildAsar({ 'package.json': '{"version":"1.4.255"}' })
  const missingBoth = await launchFromBundle(null)
  expect(await missingBoth.inspectInstalledBundleForRecovery()).toEqual(missing)
  const missingHtml = await launchFromBundle(v255, { indexHtml: false, unpackedVersion: '1.4.255' })
  expect(await missingHtml.inspectInstalledBundleForRecovery()).toEqual(missing)
  // Preserve changed-identity signal so lazy-chunk recovery routes to app:restart (which rejects incomplete) instead of location.reload().
  swapAsar(missingHtml.dir, buildAsar({ extra: '456', 'package.json': '{"version":"1.4.255"}' }))
  expect([
    await missingHtml.inspectInstalledBundleForRecovery(),
    await missingHtml.isInstalledBundleReplaced()
  ]).toEqual([missing, true])
  const intact = await launchFromBundle(v255, { unpackedVersion: '1.4.255' })
  expect(
    await intact.inspectInstalledBundleForRecovery({ execPath: join(intact.dir, 'missing.exe') })
  ).toEqual(missing)
  // Immediate ENOENT on app.asar short-circuits without waiting on hung sibling stats.
  const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  expect(
    await intact.inspectInstalledBundleForRecovery({
      lstat: (p) => (p === appState.appPath ? Promise.reject(enoent) : new Promise(() => {}))
    })
  ).toEqual(missing)
})

it('classifies same-version rename, split disk versions, permanent mismatch, and coherent files', async () => {
  const mismatch = { status: 'incomplete', reason: 'version-mismatch' }
  const asar = (v: string, extra?: string) =>
    buildAsar({ ...(extra ? { extra } : {}), 'package.json': JSON.stringify({ version: v }) })
  const [v255, v256] = [asar('1.4.255'), asar('1.4.256')]
  const sameVer = await launchFromBundle(v255, { unpackedVersion: '1.4.255' })
  expect(await sameVer.inspectInstalledBundleForRecovery()).toEqual({ status: 'ok' })
  swapAsar(sameVer.dir, asar('1.4.255', 'rebuilt'))
  expect(await sameVer.inspectInstalledBundleForRecovery()).toEqual({ status: 'replaced' })
  const split = await launchFromBundle(v255, { unpackedVersion: '1.4.256' })
  expect(await split.inspectInstalledBundleForRecovery()).toEqual(mismatch)
  swapAsar(split.dir, asar('1.4.255', '123'))
  expect([
    await split.inspectInstalledBundleForRecovery(),
    await split.isInstalledBundleReplaced()
  ]).toEqual([mismatch, true])
  const check = async (buf: Buffer, opts: Parameters<typeof launchFromBundle>[1]) =>
    (await launchFromBundle(buf, opts)).inspectInstalledBundleForRecovery()
  expect(await check(v256, { runningVersion: '1.4.255', unpackedVersion: '1.4.256' })).toEqual({
    status: 'stale'
  })
  // Missing optional CLI stamp alone or coherent matching files without a launch sample stay ok.
  expect(await check(v256, { runningVersion: '1.4.255' })).toEqual({ status: 'ok' })
  expect(await check(v255, { unpackedVersion: '1.4.255', recordLaunch: false })).toEqual({
    status: 'ok'
  })
})
