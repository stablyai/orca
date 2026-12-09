import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const appState = vi.hoisted(() => ({ appPath: '' }))

vi.mock('electron', () => ({
  app: { isPackaged: true, getAppPath: () => appState.appPath }
}))

const dirs: string[] = []

// The launch identity is module state; each case starts from a fresh launch.
async function launchFromBundle(contents: string) {
  vi.resetModules()
  const dir = mkdtempSync(join(tmpdir(), 'orca-bundle-'))
  dirs.push(dir)
  appState.appPath = join(dir, 'app.asar')
  writeFileSync(appState.appPath, contents)
  const bundle = await import('./installed-bundle-replacement')
  bundle.recordLaunchBundleIdentity()
  return { dir, isInstalledBundleReplaced: bundle.isInstalledBundleReplaced }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('reports a bundle renamed over the running one, but not one left untouched', async () => {
  const { dir, isInstalledBundleReplaced } = await launchFromBundle('v1')

  expect(await isInstalledBundleReplaced()).toBe(false)

  // Package managers stage the new archive beside the old one, then rename it over the path.
  const staged = join(dir, 'app.asar.new')
  writeFileSync(staged, 'v2-new')
  renameSync(staged, appState.appPath)

  expect(await isInstalledBundleReplaced()).toBe(true)
})

it('does not report a bundle missing mid-install, since a restart could not relaunch', async () => {
  const { isInstalledBundleReplaced } = await launchFromBundle('v1')

  rmSync(appState.appPath)

  expect(await isInstalledBundleReplaced()).toBe(false)
})
