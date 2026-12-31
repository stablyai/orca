import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureLinuxTerminalOrcaCliShimDir } from './linux-terminal-orca-cli-shim'

describe.skipIf(process.platform !== 'linux')('orca command in Linux terminals', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-cli-shim-'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  function installApp(reply: string): string {
    const resourcesPath = join(root, 'app', 'resources')
    rmSync(join(root, 'app'), { recursive: true, force: true })
    mkdirSync(join(resourcesPath, 'bin'), { recursive: true })
    writeFileSync(join(resourcesPath, 'bin', 'orca-ide'), `#!/bin/sh\necho '${reply}'\n`, {
      mode: 0o755
    })
    return resourcesPath
  }

  // Without this command, an agent's `orca` starts GNOME's screen reader.
  it('reaches this app when APPIMAGE cannot be verified, and nothing that replaces it', () => {
    vi.stubEnv('APPIMAGE', join(root, 'moved-away.AppImage'))
    const shimDir = ensureLinuxTerminalOrcaCliShimDir({
      userDataPath: join(root, 'user-data'),
      appImageCacheRootPath: join(root, 'cache'),
      resourcesPath: installApp('this app')
    })
    const runOrca = (): string =>
      execFileSync(join(shimDir ?? 'no-shim', 'orca'), { encoding: 'utf8', stdio: 'pipe' })

    expect(runOrca()).toBe('this app\n')
    installApp('something else')
    expect(runOrca).toThrow('Orca CLI is unavailable')
  })

  it('reaches a deb app upgraded in place while it runs with an inherited APPIMAGE', () => {
    vi.stubEnv('APPIMAGE', join(root, 'another-app.AppImage'))
    const resourcesPath = installApp('this app')
    writeFileSync(join(resourcesPath, 'package-type'), 'deb')
    const shimDir = ensureLinuxTerminalOrcaCliShimDir({
      userDataPath: join(root, 'user-data'),
      appImageCacheRootPath: join(root, 'cache'),
      resourcesPath
    })

    installApp('upgraded app')
    expect(execFileSync(join(shimDir ?? 'no-shim', 'orca'), { encoding: 'utf8' })).toBe(
      'upgraded app\n'
    )
  })
})
