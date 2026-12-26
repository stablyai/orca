import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as RunningCopy from './appimage-running-copy'

const NAMESPACE_KEY = 'a'.repeat(24)
const GENERATION_KEY = 'b'.repeat(24)

describe.skipIf(process.platform !== 'linux')('running AppImage copy cache permissions', () => {
  const tempDirs: string[] = []
  let copy: typeof RunningCopy

  // Each case supplies its own accounts, so it must not reuse an answer accepted for another.
  beforeEach(async () => {
    vi.resetModules()
    copy = await import('./appimage-running-copy')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function createCopyTree(cacheHomeMode: number): {
    base: string
    root: string
    cacheHome: string
    cacheRoot: string
  } {
    const base = mkdtempSync('/tmp/orca-running-copy-')
    tempDirs.push(base)
    const cacheHome = join(base, '.cache')
    const cacheRoot = join(cacheHome, 'orca', 'appimage')
    const root = join(cacheRoot, NAMESPACE_KEY, GENERATION_KEY)
    mkdirSync(root, { recursive: true })
    chmodSync(cacheHome, cacheHomeMode)
    for (const dir of [join(cacheHome, 'orca'), cacheRoot, join(cacheRoot, NAMESPACE_KEY), root]) {
      chmodSync(dir, 0o775)
    }
    return { base, root, cacheHome, cacheRoot }
  }

  // The machine's own accounts decide the answer, so the test supplies them.
  function stubAccounts(base: string, options: { members?: string; acl?: string } = {}): void {
    const bin = join(base, 'bin')
    mkdirSync(bin, { recursive: true })
    const account = `dev:x:${process.getuid?.()}:${process.getgid?.()}::/:/bin/sh`
    const group = `dev:x:${process.getgid?.()}:${options.members ?? ''}`
    writeFileSync(
      join(bin, 'getent'),
      `#!/bin/sh\n[ "$1" = passwd ] && echo '${account}' || echo '${group}'\n`,
      { mode: 0o755 }
    )
    writeFileSync(join(bin, 'getfacl'), `#!/bin/sh\necho '${options.acl ?? ''}'\n`, {
      mode: 0o755
    })
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
  }

  it('reuses a private-group cache and changes only its own directory', async () => {
    const { base, root, cacheHome, cacheRoot } = createCopyTree(0o775)
    stubAccounts(base)
    expect(await copy.rememberRunningAppImageCopy(root)).toBe(root)
    expect(await copy.runningAppImageCopy()).toBe(root)
    expect(statSync(cacheRoot).mode & 0o777).toBe(0o700)
    expect(statSync(cacheHome).mode & 0o777).toBe(0o775)
  })

  it('stops reusing the cache once its parent gives another user access', async () => {
    const { base, root, cacheHome } = createCopyTree(0o775)
    stubAccounts(base)
    expect(await copy.rememberRunningAppImageCopy(root)).toBe(root)
    stubAccounts(base, { acl: 'user:bob:rwx' })
    chmodSync(cacheHome, 0o775)
    expect(await copy.runningAppImageCopy()).toBeUndefined()
  })

  it.each([
    ['a shared group', 0o775, { members: 'bob' }],
    ['an ACL for another user', 0o775, { acl: 'user:bob:rwx' }],
    ['a world-writable parent', 0o777, {}]
  ])('rejects %s without changing the cache', async (_case, mode, accounts) => {
    const { base, root, cacheRoot } = createCopyTree(mode)
    stubAccounts(base, accounts)
    expect(await copy.rememberRunningAppImageCopy(root)).toBeUndefined()
    expect(statSync(cacheRoot).mode & 0o777).toBe(0o775)
  })
})
