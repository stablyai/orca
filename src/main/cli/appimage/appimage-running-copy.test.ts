import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { rememberRunningAppImageCopy, runningAppImageCopy } from './appimage-running-copy'

const isLinux = process.platform === 'linux'
const NAMESPACE_KEY = 'a'.repeat(24)
const GENERATION_KEY = 'b'.repeat(24)

describe.skipIf(!isLinux)('running AppImage copy cache permissions', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function createCopyTree(cacheParentMode: number): {
    root: string
    cacheHome: string
    cacheRoot: string
  } {
    const base = mkdtempSync('/tmp/orca-running-copy-')
    tempDirs.push(base)
    const home = join(base, 'home')
    const cacheHome = join(home, '.cache')
    const cacheRoot = join(cacheHome, 'orca', 'appimage')
    const root = join(cacheRoot, NAMESPACE_KEY, GENERATION_KEY)
    mkdirSync(join(root, 'resources', 'bin'), { recursive: true })
    chmodSync(home, 0o750)
    chmodSync(cacheHome, cacheParentMode)
    chmodSync(join(cacheHome, 'orca'), cacheParentMode)
    chmodSync(cacheRoot, 0o775)
    chmodSync(join(cacheRoot, NAMESPACE_KEY), 0o775)
    chmodSync(root, 0o775)
    return { root, cacheHome, cacheRoot }
  }

  it('reuses a user-owned cache created under umask 0002', async () => {
    const { root, cacheHome, cacheRoot } = createCopyTree(0o775)
    expect(await rememberRunningAppImageCopy(root)).toBe(root)
    expect(await runningAppImageCopy()).toBe(root)
    expect(statSync(cacheRoot).mode & 0o777).toBe(0o700)
    expect(statSync(cacheHome).mode & 0o022).toBe(0)
  })

  it('still rejects a world-writable non-sticky cache parent', async () => {
    const { root } = createCopyTree(0o777)
    expect(await rememberRunningAppImageCopy(root)).toBeUndefined()
  })
})
